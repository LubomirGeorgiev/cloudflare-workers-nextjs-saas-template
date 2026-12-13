import { describe, expect, test } from "vitest";

import { ADMIN_ALERT_KINDS, ADMIN_ALERT_SEVERITIES } from "@/lib/admin-alerts/alert-kinds";
import {
  EXTERNAL_ALERT_RESERVED_DETAIL_KEYS,
  EXTERNAL_ALERT_SENDER_DETAILS_MAX_ENTRIES,
} from "@/lib/admin-alerts/external-alert-rules";
import { HEARTBEAT_INTERVAL_MIN_SECONDS, HEARTBEAT_PING_STATUSES } from "@/lib/heartbeats/heartbeat-rules";
import { PUSH_SEVERITY_LEVELS } from "@/lib/push/push-rules";
import { v } from "@/lib/validation";
import {
  createHeartbeatCheckSchema,
  heartbeatCheckIdSchema,
  setHeartbeatCheckPausedSchema,
  updateHeartbeatCheckSchema,
} from "@/schemas/admin-heartbeats.schema";
import {
  pushSubscriptionIdSchema,
  savePushSubscriptionSchema,
  updateAdminEmailPreferenceSchema,
  updatePushDeviceSettingsSchema,
} from "@/schemas/admin-notifications.schema";
import {
  heartbeatPingBodySchema,
  heartbeatPingParamSchema,
  ingestAlertBodySchema,
} from "@/schemas/api/admin-ingest.schema";

const VALID_ALERT = { severity: ADMIN_ALERT_SEVERITIES.ERROR, code: "backup.failed" };

describe("ingestAlertBodySchema", () => {
  test("accepts a minimal body and a full one", () => {
    expect(v.is(ingestAlertBodySchema, VALID_ALERT)).toBe(true);
    expect(v.is(ingestAlertBodySchema, {
      ...VALID_ALERT,
      occurrenceId: "sda1",
      dedupeWindow: "day",
      details: { attempts: 3, disk: "sda1" },
    })).toBe(true);
  });

  test.each([
    ["an unknown key", { ...VALID_ALERT, message: "free text" }],
    ["a missing severity", { code: "x" }],
    ["an unknown severity", { ...VALID_ALERT, severity: "critical" }],
    ["free text in the code", { ...VALID_ALERT, code: "Backup failed on host" }],
    ["free text in the occurrence id", { ...VALID_ALERT, occurrenceId: "a b" }],
    ["free text in a detail value", { ...VALID_ALERT, details: { reason: "disk is full" } }],
    ["an object detail value", { ...VALID_ALERT, details: { nested: { a: 1 } } }],
    ["an infinite number", { ...VALID_ALERT, details: { n: Number.POSITIVE_INFINITY } }],
  ])("refuses %s", (_label, body) => {
    expect(v.is(ingestAlertBodySchema, body)).toBe(false);
  });

  test("refuses a reserved detail name", () => {
    for (const key of EXTERNAL_ALERT_RESERVED_DETAIL_KEYS) {
      expect(v.is(ingestAlertBodySchema, { ...VALID_ALERT, details: { [key]: "x" } })).toBe(false);
    }
  });

  test("refuses more details than the server keeps", () => {
    const details = (count: number) =>
      Object.fromEntries(Array.from({ length: count }, (_, index) => [`d${index}`, index]));

    expect(v.is(ingestAlertBodySchema, { ...VALID_ALERT, details: details(EXTERNAL_ALERT_SENDER_DETAILS_MAX_ENTRIES) }))
      .toBe(true);
    expect(v.is(ingestAlertBodySchema, { ...VALID_ALERT, details: details(EXTERNAL_ALERT_SENDER_DETAILS_MAX_ENTRIES + 1) }))
      .toBe(false);
  });
});

describe("the heartbeat ping", () => {
  test("an empty body is an ok ping", () => {
    expect(v.parse(heartbeatPingBodySchema, {})).toEqual({ status: HEARTBEAT_PING_STATUSES.OK });
  });

  test("a fail ping can carry an exit code", () => {
    expect(v.parse(heartbeatPingBodySchema, { status: "fail", exitCode: 1 }))
      .toEqual({ status: HEARTBEAT_PING_STATUSES.FAIL, exitCode: 1 });
    expect(v.is(heartbeatPingBodySchema, { status: "fail", exitCode: 1.5 })).toBe(false);
    expect(v.is(heartbeatPingBodySchema, { status: "ok", note: "x" })).toBe(false);
  });

  test("the name follows the code rule and is never a dot segment", () => {
    expect(v.is(heartbeatPingParamSchema, { name: "nightly-backup" })).toBe(true);
    for (const name of ["", ".", "..", "Nightly", "a/b", "x".repeat(65)]) {
      expect(v.is(heartbeatPingParamSchema, { name })).toBe(false);
    }
  });
});

describe("createHeartbeatCheckSchema", () => {
  test("bounds the interval", () => {
    const check = { name: "nightly", graceSeconds: 300, apiKeyId: "akey_1" };

    expect(v.is(createHeartbeatCheckSchema, { ...check, intervalSeconds: HEARTBEAT_INTERVAL_MIN_SECONDS })).toBe(true);
    expect(v.is(createHeartbeatCheckSchema, { ...check, intervalSeconds: HEARTBEAT_INTERVAL_MIN_SECONDS - 1 }))
      .toBe(false);
  });

  test("the edit, pause, and delete inputs name the check", () => {
    const check = { name: "nightly", intervalSeconds: 3600, graceSeconds: 300, apiKeyId: "akey_1" };

    expect(v.is(updateHeartbeatCheckSchema, { ...check, checkId: "hbc_1" })).toBe(true);
    expect(v.is(updateHeartbeatCheckSchema, check)).toBe(false);
    expect(v.is(setHeartbeatCheckPausedSchema, { checkId: "hbc_1", paused: true })).toBe(true);
    expect(v.is(heartbeatCheckIdSchema, { checkId: "" })).toBe(false);
  });
});

describe("the notification settings", () => {
  const subscription = {
    endpoint: "https://fcm.googleapis.com/fcm/send/abc",
    keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" },
    deviceName: "Work laptop",
  };

  test("accepts a browser subscription on a known push service", () => {
    expect(v.is(savePushSubscriptionSchema, subscription)).toBe(true);
  });

  test("refuses an endpoint on another host", () => {
    expect(v.is(savePushSubscriptionSchema, { ...subscription, endpoint: "https://example.com/push" })).toBe(false);
  });

  test("a device settings patch changes one field, and a kind only from the registry", () => {
    const [kind] = Object.keys(ADMIN_ALERT_KINDS);
    const subscriptionId = "psub_1";

    expect(v.is(updatePushDeviceSettingsSchema, { subscriptionId, deviceName: "Phone" })).toBe(true);
    expect(v.is(updatePushDeviceSettingsSchema, { subscriptionId, severityLevel: PUSH_SEVERITY_LEVELS.ERRORS })).toBe(true);
    expect(v.is(updatePushDeviceSettingsSchema, { subscriptionId, kindChange: { kind, enabled: false } })).toBe(true);
    expect(v.is(updatePushDeviceSettingsSchema, { subscriptionId, kindChange: { kind: "no_such_kind", enabled: false } }))
      .toBe(false);
  });

  test("a device settings patch with no change is refused", () => {
    expect(v.is(updatePushDeviceSettingsSchema, { subscriptionId: "psub_1" })).toBe(false);
  });

  test("a device action names the device", () => {
    expect(v.is(pushSubscriptionIdSchema, { subscriptionId: "psub_1" })).toBe(true);
    expect(v.is(pushSubscriptionIdSchema, {})).toBe(false);
  });

  test("the email switch is a boolean", () => {
    expect(v.is(updateAdminEmailPreferenceSchema, { emailErrorsEnabled: true })).toBe(true);
    expect(v.is(updateAdminEmailPreferenceSchema, { emailErrorsEnabled: "yes" })).toBe(false);
  });
});
