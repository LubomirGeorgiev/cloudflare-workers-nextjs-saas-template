import { describe, expect, test } from "vitest";

import { PUSH_ENDPOINT_MAX_LENGTH } from "@/constants";
import {
  ADMIN_ALERT_KINDS,
  ADMIN_ALERT_SEVERITIES,
  ADMIN_ALERT_SOURCES,
  type AdminAlertKind,
} from "@/lib/admin-alerts/alert-kinds";
import { selectAdminAlertPath, selectAlertTitle } from "@/lib/admin-alerts/alert-rules";
import {
  PUSH_SEVERITY_LEVELS,
  WEB_PUSH_REFUSALS,
  buildAlertEmailDedupeKey,
  buildAlertPushPayload,
  buildCommentEmailDedupeKey,
  buildCommentPushPayload,
  buildWebPushRefusal,
  groupPushResults,
  isAllowedPushEndpoint,
  isTransientPushStatus,
  shouldPushCommentToDevice,
  shouldPushToDevice,
  shouldRetryAlertPush,
  type PushDeviceSettings,
  type WebPushResult,
} from "@/lib/push/push-rules";

const KINDS = Object.keys(ADMIN_ALERT_KINDS) as AdminAlertKind[];
const INTERNAL_KIND = KINDS.find((kind) => ADMIN_ALERT_KINDS[kind].source === ADMIN_ALERT_SOURCES.INTERNAL);
const EXTERNAL_KIND = KINDS.find((kind) => ADMIN_ALERT_KINDS[kind].source === ADMIN_ALERT_SOURCES.EXTERNAL);
const [ANY_KIND] = KINDS;

const ALL_ON: PushDeviceSettings = {
  severityLevel: PUSH_SEVERITY_LEVELS.ALL,
  internalEnabled: true,
  externalEnabled: true,
  disabledKinds: [],
};

function push({ kind = ANY_KIND, severity = ADMIN_ALERT_SEVERITIES.ERROR, device = {} }: {
  kind?: string;
  severity?: (typeof ADMIN_ALERT_SEVERITIES)[keyof typeof ADMIN_ALERT_SEVERITIES];
  device?: Partial<PushDeviceSettings>;
}): boolean {
  return shouldPushToDevice({ alert: { kind, severity }, device: { ...ALL_ON, ...device } });
}

describe("shouldPushToDevice", () => {
  test("a device with every setting on gets every alert", () => {
    for (const kind of KINDS) {
      for (const severity of Object.values(ADMIN_ALERT_SEVERITIES)) {
        expect(push({ kind, severity })).toBe(true);
      }
    }
  });

  test("off gets nothing", () => {
    for (const severity of Object.values(ADMIN_ALERT_SEVERITIES)) {
      expect(push({ severity, device: { severityLevel: PUSH_SEVERITY_LEVELS.OFF } })).toBe(false);
    }
  });

  test("errors gets errors only", () => {
    const device = { severityLevel: PUSH_SEVERITY_LEVELS.ERRORS };

    expect(push({ severity: ADMIN_ALERT_SEVERITIES.ERROR, device })).toBe(true);
    expect(push({ severity: ADMIN_ALERT_SEVERITIES.WARNING, device })).toBe(false);
  });

  test.runIf(INTERNAL_KIND && EXTERNAL_KIND)("each source toggle covers only its own kinds", () => {
    expect(push({ kind: INTERNAL_KIND, device: { internalEnabled: false } })).toBe(false);
    expect(push({ kind: EXTERNAL_KIND, device: { internalEnabled: false } })).toBe(true);
    expect(push({ kind: EXTERNAL_KIND, device: { externalEnabled: false } })).toBe(false);
    expect(push({ kind: INTERNAL_KIND, device: { externalEnabled: false } })).toBe(true);
  });

  test("a disabled kind is off, and every other kind stays on", () => {
    const device = { disabledKinds: [ANY_KIND] };

    expect(push({ kind: ANY_KIND, device })).toBe(false);
    for (const kind of KINDS.filter((candidate) => candidate !== ANY_KIND)) {
      expect(push({ kind, device })).toBe(true);
    }
  });

  test("a stored kind that the registry no longer has follows the internal toggle", () => {
    expect(push({ kind: "removed_kind" })).toBe(true);
    expect(push({ kind: "removed_kind", device: { internalEnabled: false } })).toBe(false);
    expect(push({ kind: "removed_kind", device: { externalEnabled: false } })).toBe(true);
  });
});

describe("buildAlertPushPayload", () => {
  test("holds the severity, the title, and the code detail, and tags with the alert id", () => {
    const payload = buildAlertPushPayload({
      alert: {
        id: "aal_1",
        kind: ANY_KIND,
        severity: ADMIN_ALERT_SEVERITIES.ERROR,
        details: { code: "backup.failed", teamId: "team_secret", attempts: 3 },
      },
    });

    expect(payload).toEqual({
      title: selectAlertTitle(ANY_KIND),
      body: expect.stringContaining("backup.failed"),
      url: selectAdminAlertPath("aal_1"),
      tag: "aal_1",
      severity: ADMIN_ALERT_SEVERITIES.ERROR,
    });
    expect(payload.body).toContain(selectAlertTitle(ANY_KIND));
    expect(payload.body).not.toContain("team_secret");
    expect(payload.body).not.toContain("3");
  });

  test("uses the check detail when there is no code", () => {
    const payload = buildAlertPushPayload({
      alert: { id: "aal_2", kind: ANY_KIND, severity: ADMIN_ALERT_SEVERITIES.WARNING, details: { check: "nightly-backup" } },
    });

    expect(payload.body).toContain("nightly-backup");
  });

  test("names the severity, so an error and a warning read differently", () => {
    const alert = { id: "aal_3", kind: ANY_KIND, details: null };
    const error = buildAlertPushPayload({ alert: { ...alert, severity: ADMIN_ALERT_SEVERITIES.ERROR } });
    const warning = buildAlertPushPayload({ alert: { ...alert, severity: ADMIN_ALERT_SEVERITIES.WARNING } });

    expect(error.body).not.toBe(warning.body);
    expect(error.body).toContain(selectAlertTitle(ANY_KIND));
  });
});

describe("isAllowedPushEndpoint", () => {
  test.each([
    "https://fcm.googleapis.com/fcm/send/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://web.push.apple.com/QGx",
    "https://wns2-par02p.notify.windows.com/w/?token=abc",
    "https://eu.push.services.mozilla.com/abc",
  ])("accepts %s", (endpoint) => {
    expect(isAllowedPushEndpoint(endpoint)).toBe(true);
  });

  test.each([
    ["plain http", "http://fcm.googleapis.com/fcm/send/abc"],
    ["another host", "https://example.com/push"],
    ["a look-alike suffix", "https://evilpush.apple.com/x"],
    ["the bare wildcard domain", "https://push.apple.com/x"],
    ["a host that only starts like one", "https://fcm.googleapis.com.example.com/x"],
    ["a port", "https://fcm.googleapis.com:8443/x"],
    ["a user", "https://user@fcm.googleapis.com/x"],
    ["not a URL", "fcm.googleapis.com/x"],
  ])("refuses %s", (_label, endpoint) => {
    expect(isAllowedPushEndpoint(endpoint)).toBe(false);
  });

  test("refuses an endpoint over the length limit", () => {
    const base = "https://fcm.googleapis.com/";

    expect(isAllowedPushEndpoint(`${base}${"a".repeat(PUSH_ENDPOINT_MAX_LENGTH)}`)).toBe(false);
    expect(isAllowedPushEndpoint(`${base}${"a".repeat(PUSH_ENDPOINT_MAX_LENGTH - base.length)}`)).toBe(true);
  });
});

const OK: WebPushResult = { ok: true };
const GONE: WebPushResult = { ok: false, gone: true, status: 410, transient: false };
const TRANSIENT: WebPushResult = { ok: false, gone: false, status: 0, transient: true };
const PERMANENT: WebPushResult = { ok: false, gone: false, status: 400, transient: false };

describe("isTransientPushStatus", () => {
  test.each([429, 500, 502, 503])("%i can pass on a retry", (status) => {
    expect(isTransientPushStatus(status)).toBe(true);
  });

  test.each([400, 401, 403, 404, 410, 413])("%i cannot", (status) => {
    expect(isTransientPushStatus(status)).toBe(false);
  });
});

describe("shouldRetryAlertPush", () => {
  function sends(results: readonly WebPushResult[]) {
    return results.map((result, index) => ({ deviceId: `psub_${index}`, result }));
  }

  test("retries when every device send failed for a transient reason", () => {
    expect(shouldRetryAlertPush({ sends: sends([TRANSIENT, TRANSIENT]) })).toBe(true);
  });

  test.each([
    ["no device", []],
    ["one success", [OK, TRANSIENT]],
    ["a permanent failure", [TRANSIENT, PERMANENT]],
    ["a gone device", [TRANSIENT, GONE]],
    ["a refused send", [TRANSIENT, buildWebPushRefusal(WEB_PUSH_REFUSALS.VAPID_SIGNING_FAILED)]],
  ])("does not retry with %s", (_label, results) => {
    expect(shouldRetryAlertPush({ sends: sends(results) })).toBe(false);
  });
});

describe("buildWebPushRefusal", () => {
  test("gives each refusal its own value, and never a transient one", () => {
    const refusals = Object.values(WEB_PUSH_REFUSALS).map((refusal) => buildWebPushRefusal(refusal));

    expect(new Set(refusals.map((result) => !result.ok && result.refusal)).size).toBe(refusals.length);
    expect(refusals.every((result) => !result.ok && !result.transient && !result.gone)).toBe(true);
  });
});

describe("buildAlertEmailDedupeKey", () => {
  test("gives one key for each occurrence and recipient", () => {
    const key = (overrides: Partial<{ alertId: string; deliveryVersion: number; userId: string }> = {}) =>
      buildAlertEmailDedupeKey({ alertId: "aal_1", deliveryVersion: 100, userId: "usr_1", ...overrides });

    expect(key()).toBe(key());
    expect(new Set([key(), key({ alertId: "aal_2" }), key({ deliveryVersion: 101 }), key({ userId: "usr_2" })]).size)
      .toBe(4);
  });
});

describe("groupPushResults", () => {
  test("splits the device ids by the result that each send carries", () => {
    expect(groupPushResults({
      sends: [
        { deviceId: "a", result: OK },
        { deviceId: "b", result: GONE },
        { deviceId: "c", result: TRANSIENT },
        { deviceId: "d", result: OK },
        { deviceId: "e", result: PERMANENT },
      ],
    })).toEqual({ succeededIds: ["a", "d"], failedIds: ["c", "e"], goneIds: ["b"] });
  });

  // The old form matched results to ids by position, so a missing result moved the rest.
  test("does not depend on the order or the count of the results", () => {
    expect(groupPushResults({
      sends: [{ deviceId: "e", result: PERMANENT }, { deviceId: "a", result: OK }],
    })).toEqual({ succeededIds: ["a"], failedIds: ["e"], goneIds: [] });
  });
});

describe("shouldPushCommentToDevice", () => {
  // Null is the value of a device saved before the switch existed, and of a new device.
  test.each([
    { commentsEnabled: null, expected: true },
    { commentsEnabled: true, expected: true },
    { commentsEnabled: false, expected: false },
  ])("a device with commentsEnabled $commentsEnabled gets comments: $expected", ({ commentsEnabled, expected }) => {
    expect(shouldPushCommentToDevice({ commentsEnabled })).toBe(expected);
  });
});

describe("buildCommentPushPayload", () => {
  test("opens the alert page, tags with the comment id, and holds only the given line", () => {
    const payload = buildCommentPushPayload({ alertId: "aal_1", commentId: "aac_1", text: "Ana commented on X" });

    expect(payload).toMatchObject({
      title: "Ana commented on X",
      url: selectAdminAlertPath("aal_1"),
      tag: "aac_1",
      severity: ADMIN_ALERT_SEVERITIES.WARNING,
    });
  });
});

describe("buildCommentEmailDedupeKey", () => {
  test("is one key for each comment, delivery, and recipient", () => {
    const base = { commentId: "aac_1", deliveryVersion: 100, userId: "usr_1" };
    const keys = new Set([
      buildCommentEmailDedupeKey(base),
      buildCommentEmailDedupeKey({ ...base, commentId: "aac_2" }),
      buildCommentEmailDedupeKey({ ...base, deliveryVersion: 101 }),
      buildCommentEmailDedupeKey({ ...base, userId: "usr_2" }),
    ]);

    expect(keys.size).toBe(4);
    expect(buildCommentEmailDedupeKey(base)).toBe(buildCommentEmailDedupeKey({ ...base }));
    expect(buildCommentEmailDedupeKey(base)).not.toBe(
      buildAlertEmailDedupeKey({ alertId: base.commentId, deliveryVersion: base.deliveryVersion, userId: base.userId }),
    );
  });
});
