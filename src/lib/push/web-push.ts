import "server-only";

import { ADMIN_ALERT_SEVERITIES, type AdminAlertSeverity } from "@/lib/admin-alerts/alert-kinds";
import {
  buildWebPushRefusal,
  isAllowedPushEndpoint,
  isTransientPushStatus,
  WEB_PUSH_REFUSALS,
  type AlertPushPayload,
  type WebPushResult,
} from "@/lib/push/push-rules";
import { lazyValueByKey } from "@/utils/lazy-value";

// Web Push with VAPID (RFC 8292) and aes128gcm payload encryption (RFC 8291, RFC 8188), on
// WebCrypto. Push is off while any of the three VAPID variables is empty.

// RFC 8292 lets a push service refuse a token that lives longer than 24 hours.
const VAPID_TOKEN_LIFETIME_SECONDS = 12 * 60 * 60;
const PUSH_SEND_TIMEOUT_MS = 10_000;
// One record holds the full payload. RFC 8291 caps the plaintext at 3993 bytes of a 4096-byte body.
const RECORD_SIZE = 4096;
const PLAINTEXT_MAX_BYTES = 3993;
// RFC 8030: a Topic is at most 32 characters of the URL-safe base64 alphabet.
const TOPIC_MAX_LENGTH = 32;

const SALT_BYTES = 16;
const AUTH_SECRET_BYTES = 16;
const P256_PUBLIC_KEY_BYTES = 65;
const P256_PRIVATE_KEY_BYTES = 32;
const UNCOMPRESSED_POINT_PREFIX = 0x04;
const LAST_RECORD_DELIMITER = 0x02;

const URGENCY_BY_SEVERITY = {
  [ADMIN_ALERT_SEVERITIES.ERROR]: "high",
  [ADMIN_ALERT_SEVERITIES.WARNING]: "normal",
} as const satisfies Record<AdminAlertSeverity, string>;

const WEB_PUSH_ENV_VARS = ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"] as const;

const textEncoder = new TextEncoder();

// Per isolate: an import is pure WebCrypto work with no I/O, and the key is not extractable.
const getVapidSigningKey = lazyValueByKey(importVapidSigningKey);

/** Whether this deployment has the VAPID key pair and subject. Without them, no push job sends. */
export function isWebPushConfigured(): boolean {
  return listMissingWebPushEnvVars().length === 0;
}

/** The VAPID env vars that are empty. The settings page shows them when push is off. */
export function listMissingWebPushEnvVars(): string[] {
  return WEB_PUSH_ENV_VARS.filter((name) => !process.env[name]);
}

/** The public key that the browser passes to `pushManager.subscribe`, or null when push is off. */
export function getVapidPublicKey(): string | null {
  return isWebPushConfigured() ? process.env.VAPID_PUBLIC_KEY : null;
}

/**
 * Encrypts the payload for one subscription and sends it to the push service. `gone` is true for
 * 404 and 410: the caller then deletes the subscription. A send that the Worker refuses returns its
 * `refusal`. Throws only when the VAPID keys are bad.
 */
export async function sendWebPush({
  subscription,
  payload,
  ttlSeconds,
}: {
  subscription: WebPushSubscription;
  payload: AlertPushPayload;
  ttlSeconds: number;
}): Promise<WebPushResult> {
  if (!isWebPushConfigured()) {
    return buildWebPushRefusal(WEB_PUSH_REFUSALS.NOT_CONFIGURED);
  }

  // Before any fetch: the Worker never sends a signed request to a host that a caller picked.
  if (!isAllowedPushEndpoint(subscription.endpoint)) {
    return buildWebPushRefusal(WEB_PUSH_REFUSALS.ENDPOINT_NOT_ALLOWED);
  }

  const plaintext = textEncoder.encode(JSON.stringify(payload));

  if (plaintext.length > PLAINTEXT_MAX_BYTES) {
    return buildWebPushRefusal(WEB_PUSH_REFUSALS.PAYLOAD_TOO_LARGE);
  }

  const authorization = await buildVapidAuthorization({ endpoint: subscription.endpoint, now: new Date() });
  const body = await encryptPushPayload({ plaintext, p256dh: subscription.p256dh, auth: subscription.auth })
    // The payload size is checked above, so only the device keys can be out of range here.
    .catch(() => null);

  if (!body) {
    return buildWebPushRefusal(WEB_PUSH_REFUSALS.BAD_SUBSCRIPTION_KEYS);
  }

  return postToPushService({ endpoint: subscription.endpoint, authorization, body, payload, ttlSeconds });
}

/**
 * The `Authorization` header value: a VAPID JWT (ES256) for the origin of the endpoint, and the
 * public key. Exported for the unit test of the token.
 */
export async function buildVapidAuthorization({ endpoint, now }: { endpoint: string; now: Date }): Promise<string> {
  const { publicKey, privateKey, subject } = readVapidConfig();
  const signingKey = await getVapidSigningKey(`${publicKey}.${privateKey}`);
  const header = encodeBase64Url(textEncoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = encodeBase64Url(textEncoder.encode(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(now.getTime() / 1000) + VAPID_TOKEN_LIFETIME_SECONDS,
    sub: subject,
  })));
  const signingInput = `${header}.${claims}`;
  // WebCrypto gives the raw r || s form, which is the JWS form of an ES256 signature.
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    signingKey,
    textEncoder.encode(signingInput),
  );

  return `vapid t=${signingInput}.${encodeBase64Url(new Uint8Array(signature))}, k=${encodeBase64Url(decodeBase64Url(publicKey))}`;
}

/**
 * The aes128gcm body for one subscription (RFC 8291, RFC 8188): one record, no padding. The unit
 * test passes `salt` and `localKeys` to check the RFC 8291 test vector. Production passes neither.
 */
export async function encryptPushPayload({
  plaintext,
  p256dh,
  auth,
  salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES)),
  localKeys,
}: {
  plaintext: Uint8Array;
  p256dh: string;
  auth: string;
  salt?: Uint8Array<ArrayBuffer>;
  localKeys?: CryptoKeyPair;
}): Promise<Uint8Array<ArrayBuffer>> {
  const userAgentPublicKey = decodeBase64Url(p256dh);
  const authSecret = decodeBase64Url(auth);

  if (
    plaintext.length > PLAINTEXT_MAX_BYTES
    || authSecret.length !== AUTH_SECRET_BYTES
    || !isUncompressedP256Point(userAgentPublicKey)
  ) {
    throw new Error("Push payload or subscription keys are out of range");
  }

  const userAgentKey = await crypto.subtle.importKey(
    "raw",
    userAgentPublicKey,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const appServerKeys = localKeys ?? await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );
  const appServerPublicKey = new Uint8Array(await crypto.subtle.exportKey("raw", appServerKeys.publicKey));
  const ecdhSecret = await crypto.subtle.deriveBits(
    { name: "ECDH", public: userAgentKey },
    appServerKeys.privateKey,
    256,
  );
  const inputKey = await hkdf({
    salt: authSecret,
    inputKey: new Uint8Array(ecdhSecret),
    info: concatBytes([textEncoder.encode("WebPush: info\0"), userAgentPublicKey, appServerPublicKey]),
    bits: 256,
  });
  const [contentKey, nonce] = await Promise.all([
    hkdf({ salt, inputKey, info: textEncoder.encode("Content-Encoding: aes128gcm\0"), bits: 128 }),
    hkdf({ salt, inputKey, info: textEncoder.encode("Content-Encoding: nonce\0"), bits: 96 }),
  ]);
  const aesKey = await crypto.subtle.importKey("raw", contentKey, "AES-GCM", false, ["encrypt"]);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce },
    aesKey,
    concatBytes([plaintext, Uint8Array.of(LAST_RECORD_DELIMITER)]),
  );
  const recordSize = new Uint8Array(4);
  new DataView(recordSize.buffer).setUint32(0, RECORD_SIZE);

  return concatBytes([
    salt,
    recordSize,
    Uint8Array.of(appServerPublicKey.length),
    appServerPublicKey,
    new Uint8Array(ciphertext),
  ]);
}

async function postToPushService({
  endpoint,
  authorization,
  body,
  payload,
  ttlSeconds,
}: {
  endpoint: string;
  authorization: string;
  body: Uint8Array<ArrayBuffer>;
  payload: AlertPushPayload;
  ttlSeconds: number;
}): Promise<WebPushResult> {
  const headers = new Headers({
    Authorization: authorization,
    "Content-Encoding": "aes128gcm",
    "Content-Type": "application/octet-stream",
    TTL: String(ttlSeconds),
    Urgency: URGENCY_BY_SEVERITY[payload.severity],
    // A newer message with the same Topic replaces an undelivered one at the push service.
    Topic: await buildPushTopic(payload.tag),
  });

  let response: Response;

  try {
    // No redirect: the allowlist covers only the endpoint host.
    response = await fetch(endpoint, {
      method: "POST",
      headers,
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(PUSH_SEND_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, gone: false, status: 0, transient: true };
  }

  // The body is a short status text. Cancel it, so the connection does not wait for a read.
  await response.body?.cancel().catch(() => undefined);

  if (response.ok) {
    return { ok: true };
  }

  return {
    ok: false,
    gone: response.status === 404 || response.status === 410,
    status: response.status,
    transient: isTransientPushStatus(response.status),
  };
}

/**
 * The Topic for a tag. A tag can be longer than a Topic or hold other characters, so the Topic is
 * a hash of the tag: it always fits, and one tag always gives one Topic.
 */
async function buildPushTopic(tag: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(tag));

  return encodeBase64Url(new Uint8Array(digest)).slice(0, TOPIC_MAX_LENGTH);
}

async function importVapidSigningKey(keyPair: string): Promise<CryptoKey> {
  const [publicKey = "", privateKey = ""] = keyPair.split(".");
  const point = decodeBase64Url(publicKey);
  const scalar = decodeBase64Url(privateKey);

  if (!isUncompressedP256Point(point) || scalar.length !== P256_PRIVATE_KEY_BYTES) {
    throw new Error("VAPID_PUBLIC_KEY or VAPID_PRIVATE_KEY has the wrong length");
  }

  return crypto.subtle.importKey(
    "jwk",
    {
      kty: "EC",
      crv: "P-256",
      x: encodeBase64Url(point.slice(1, 33)),
      y: encodeBase64Url(point.slice(33, 65)),
      d: encodeBase64Url(scalar),
    },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
}

async function hkdf({
  salt,
  inputKey,
  info,
  bits,
}: {
  salt: Uint8Array<ArrayBuffer>;
  inputKey: Uint8Array<ArrayBuffer>;
  info: Uint8Array<ArrayBuffer>;
  bits: number;
}): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey("raw", inputKey, "HKDF", false, ["deriveBits"]);

  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bits));
}

function readVapidConfig(): { publicKey: string; privateKey: string; subject: string } {
  return {
    publicKey: process.env.VAPID_PUBLIC_KEY,
    privateKey: process.env.VAPID_PRIVATE_KEY,
    subject: process.env.VAPID_SUBJECT,
  };
}

function isUncompressedP256Point(bytes: Uint8Array): boolean {
  return bytes.length === P256_PUBLIC_KEY_BYTES && bytes[0] === UNCOMPRESSED_POINT_PREFIX;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;

  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }

  return result;
}

function decodeBase64Url(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(Buffer.from(value, "base64url"));
}

function encodeBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

interface WebPushSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
}
