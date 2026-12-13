import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { ADMIN_ALERT_SEVERITIES } from "@/lib/admin-alerts/alert-kinds";
import { WEB_PUSH_REFUSALS, buildWebPushRefusal, type AlertPushPayload } from "@/lib/push/push-rules";

vi.mock("server-only", () => ({}));

const {
  buildVapidAuthorization,
  encryptPushPayload,
  getVapidPublicKey,
  isWebPushConfigured,
  listMissingWebPushEnvVars,
  sendWebPush,
} = await import("@/lib/push/web-push");

const VAPID_KEYS = ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"] as const;
// RFC 8030: a Topic is at most 32 characters of the URL-safe base64 alphabet.
const TOPIC_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

// RFC 8291 section 5 and appendix A.
const RFC_8291 = {
  plaintext: "When I grow up, I want to be a watermelon",
  appServerPrivateKey: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  appServerPublicKey: "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  userAgentPublicKey: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  authSecret: "BTBZMqHH6r4Tts7J_aSIgg",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  body:
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8w" +
    "EqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
} as const;

const SUBSCRIPTION = {
  endpoint: "https://fcm.googleapis.com/fcm/send/device-token",
  p256dh: RFC_8291.userAgentPublicKey,
  auth: RFC_8291.authSecret,
};

const PAYLOAD: AlertPushPayload = {
  title: "Alert title",
  body: "Error · Alert title",
  url: "/admin/alerts",
  tag: "aal_test",
  severity: ADMIN_ALERT_SEVERITIES.ERROR,
};

const fetchMock = vi.fn<typeof fetch>();

function stubVapid(values: Partial<Record<(typeof VAPID_KEYS)[number], string>>) {
  for (const key of VAPID_KEYS) {
    vi.stubEnv(key, values[key] ?? "");
  }
}

function stubValidVapid() {
  stubVapid({
    VAPID_PUBLIC_KEY: RFC_8291.appServerPublicKey,
    VAPID_PRIVATE_KEY: RFC_8291.appServerPrivateKey,
    VAPID_SUBJECT: "mailto:ops@example.com",
  });
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(Buffer.from(value, "base64url"));
}

async function importAppServerKeys(): Promise<CryptoKeyPair> {
  const publicKey = fromBase64Url(RFC_8291.appServerPublicKey);
  const algorithm = { name: "ECDH", namedCurve: "P-256" };

  return {
    publicKey: await crypto.subtle.importKey("raw", publicKey, algorithm, true, []),
    privateKey: await crypto.subtle.importKey("jwk", {
      kty: "EC",
      crv: "P-256",
      x: Buffer.from(publicKey.slice(1, 33)).toString("base64url"),
      y: Buffer.from(publicKey.slice(33, 65)).toString("base64url"),
      d: RFC_8291.appServerPrivateKey,
    }, algorithm, false, ["deriveBits"]),
  };
}

function sentRequest(): { url: string; init: RequestInit; headers: Headers } {
  const [url, init = {}] = fetchMock.mock.calls[0] ?? [];

  return { url: String(url), init, headers: new Headers(init.headers) };
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

// Push is off until a deployment sets all three values, and the settings page says so.
describe("the VAPID configuration", () => {
  test("is off while any value is empty", () => {
    for (const missing of VAPID_KEYS) {
      stubVapid({ VAPID_PUBLIC_KEY: "pub", VAPID_PRIVATE_KEY: "priv", VAPID_SUBJECT: "mailto:ops@example.com", [missing]: "" });

      expect(isWebPushConfigured()).toBe(false);
      expect(getVapidPublicKey()).toBeNull();
      expect(listMissingWebPushEnvVars()).toEqual([missing]);
    }
  });

  test("is on with all three, and gives the public key only", () => {
    stubVapid({ VAPID_PUBLIC_KEY: "pub", VAPID_PRIVATE_KEY: "priv", VAPID_SUBJECT: "mailto:ops@example.com" });

    expect(isWebPushConfigured()).toBe(true);
    expect(getVapidPublicKey()).toBe("pub");
  });
});

describe("encryptPushPayload", () => {
  test("gives the RFC 8291 test vector body for its salt and key pair", async () => {
    const body = await encryptPushPayload({
      plaintext: new TextEncoder().encode(RFC_8291.plaintext),
      p256dh: RFC_8291.userAgentPublicKey,
      auth: RFC_8291.authSecret,
      salt: fromBase64Url(RFC_8291.salt),
      localKeys: await importAppServerKeys(),
    });

    expect(Buffer.from(body).toString("base64url")).toBe(RFC_8291.body);
  });

  test("uses a new salt and key pair for each message", async () => {
    const encrypt = () => encryptPushPayload({
      plaintext: new TextEncoder().encode(RFC_8291.plaintext),
      p256dh: RFC_8291.userAgentPublicKey,
      auth: RFC_8291.authSecret,
    });
    const [first, second] = await Promise.all([encrypt(), encrypt()]);

    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(false);
    expect(first.length).toBe(fromBase64Url(RFC_8291.body).length);
  });

  test("refuses a key that is not a P-256 point and an auth secret of the wrong length", async () => {
    const plaintext = new TextEncoder().encode(RFC_8291.plaintext);

    await expect(encryptPushPayload({ plaintext, p256dh: "AAAA", auth: RFC_8291.authSecret })).rejects.toThrow();
    await expect(encryptPushPayload({ plaintext, p256dh: RFC_8291.userAgentPublicKey, auth: "AAAA" })).rejects.toThrow();
  });
});

describe("buildVapidAuthorization", () => {
  test("signs an ES256 JWT for the endpoint origin that the public key verifies", async () => {
    stubValidVapid();
    const now = new Date("2026-12-12T10:00:00.000Z");

    const authorization = await buildVapidAuthorization({ endpoint: SUBSCRIPTION.endpoint, now });

    const match = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(authorization);
    expect(match).not.toBeNull();
    const [, header = "", claims = "", signature = "", publicKey = ""] = match ?? [];
    expect(publicKey).toBe(RFC_8291.appServerPublicKey);
    expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({ typ: "JWT", alg: "ES256" });

    const decodedClaims = JSON.parse(Buffer.from(claims, "base64url").toString()) as Record<string, unknown>;
    expect(decodedClaims).toEqual({
      aud: new URL(SUBSCRIPTION.endpoint).origin,
      exp: expect.any(Number),
      sub: "mailto:ops@example.com",
    });
    // RFC 8292: a push service may refuse a token that lives longer than 24 hours.
    const lifetimeSeconds = Number(decodedClaims.exp) - now.getTime() / 1000;
    expect(lifetimeSeconds).toBeGreaterThan(0);
    expect(lifetimeSeconds).toBeLessThanOrEqual(24 * 60 * 60);

    const verifyKey = await crypto.subtle.importKey(
      "raw",
      fromBase64Url(publicKey),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    await expect(crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      verifyKey,
      fromBase64Url(signature),
      new TextEncoder().encode(`${header}.${claims}`),
    )).resolves.toBe(true);
  });
});

describe("sendWebPush", () => {
  test("refuses an endpoint off the allowlist before any fetch", async () => {
    stubValidVapid();

    const result = await sendWebPush({
      subscription: { ...SUBSCRIPTION, endpoint: "https://example.com/push" },
      payload: PAYLOAD,
      ttlSeconds: 60,
    });

    expect(result).toEqual(buildWebPushRefusal(WEB_PUSH_REFUSALS.ENDPOINT_NOT_ALLOWED));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("sends nothing while push is off", async () => {
    stubVapid({});

    const result = await sendWebPush({ subscription: SUBSCRIPTION, payload: PAYLOAD, ttlSeconds: 60 });

    expect(result).toEqual(buildWebPushRefusal(WEB_PUSH_REFUSALS.NOT_CONFIGURED));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("refuses a payload too large for one record before any fetch", async () => {
    stubValidVapid();

    const result = await sendWebPush({
      subscription: SUBSCRIPTION,
      payload: { ...PAYLOAD, body: "x".repeat(4096) },
      ttlSeconds: 60,
    });

    expect(result).toEqual(buildWebPushRefusal(WEB_PUSH_REFUSALS.PAYLOAD_TOO_LARGE));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("posts an encrypted body with the Web Push headers and a timeout", async () => {
    stubValidVapid();
    fetchMock.mockResolvedValue(new Response(null, { status: 201 }));

    const result = await sendWebPush({ subscription: SUBSCRIPTION, payload: PAYLOAD, ttlSeconds: 3600 });

    expect(result).toEqual({ ok: true });
    const { url, init, headers } = sentRequest();
    expect(url).toBe(SUBSCRIPTION.endpoint);
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("manual");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(headers.get("TTL")).toBe("3600");
    expect(headers.get("Content-Encoding")).toBe("aes128gcm");
    expect(headers.get("Urgency")).toBe("high");
    expect(headers.get("Topic")).toMatch(TOPIC_PATTERN);
    expect(headers.get("Authorization")).toMatch(/^vapid t=.+, k=.+$/);
    // The body is ciphertext: the payload text must not be in it.
    expect(Buffer.from(init.body as Uint8Array).toString()).not.toContain(PAYLOAD.title);
  });

  test("sends a warning with normal urgency", async () => {
    stubValidVapid();
    fetchMock.mockResolvedValue(new Response(null, { status: 201 }));

    await sendWebPush({
      subscription: SUBSCRIPTION,
      payload: { ...PAYLOAD, severity: ADMIN_ALERT_SEVERITIES.WARNING },
      ttlSeconds: 60,
    });

    expect(sentRequest().headers.get("Urgency")).toBe("normal");
  });

  // A tag that is too long or has other characters still gets a valid Topic, so it still collapses.
  test("derives one valid Topic for each tag, whatever its length or alphabet", async () => {
    stubValidVapid();
    fetchMock.mockResolvedValue(new Response(null, { status: 201 }));
    const tags = ["a tag with spaces", `push_test_${"x".repeat(64)}`, "a tag with spaces", "aal_1"];

    for (const tag of tags) {
      await sendWebPush({ subscription: SUBSCRIPTION, payload: { ...PAYLOAD, tag }, ttlSeconds: 60 });
    }

    const topics = fetchMock.mock.calls.map(([, init]) => new Headers((init as RequestInit).headers).get("Topic"));
    expect(topics.every((topic) => topic !== null && TOPIC_PATTERN.test(topic))).toBe(true);
    expect(topics[0]).toBe(topics[2]);
    expect(new Set(topics).size).toBe(3);
  });

  test.each([
    [404, { gone: true, transient: false }],
    [410, { gone: true, transient: false }],
    [400, { gone: false, transient: false }],
    [413, { gone: false, transient: false }],
    [429, { gone: false, transient: true }],
    [503, { gone: false, transient: true }],
  ])("maps status %i", async (status, expected) => {
    stubValidVapid();
    fetchMock.mockResolvedValue(new Response("no", { status }));

    await expect(sendWebPush({ subscription: SUBSCRIPTION, payload: PAYLOAD, ttlSeconds: 60 }))
      .resolves.toEqual({ ok: false, status, ...expected });
  });

  test("a network error or a timeout is a transient failure with no status", async () => {
    stubValidVapid();
    fetchMock.mockRejectedValue(new DOMException("timed out", "TimeoutError"));

    await expect(sendWebPush({ subscription: SUBSCRIPTION, payload: PAYLOAD, ttlSeconds: 60 }))
      .resolves.toEqual({ ok: false, gone: false, status: 0, transient: true });
  });

  test("bad device keys fail without a fetch and without a retry", async () => {
    stubValidVapid();

    await expect(sendWebPush({ subscription: { ...SUBSCRIPTION, p256dh: "AAAA" }, payload: PAYLOAD, ttlSeconds: 60 }))
      .resolves.toEqual(buildWebPushRefusal(WEB_PUSH_REFUSALS.BAD_SUBSCRIPTION_KEYS));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
