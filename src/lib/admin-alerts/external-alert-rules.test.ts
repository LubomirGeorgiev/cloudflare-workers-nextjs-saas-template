import { describe, expect, test } from "vitest";

import { ADMIN_ALERT_SEVERITIES } from "@/lib/admin-alerts/alert-kinds";
import { ADMIN_ALERT_DEDUPE_WINDOWS, buildAlertDedupeKey } from "@/lib/admin-alerts/alert-rules";
import {
  EXTERNAL_ALERT_UNREAD_CAP_PER_KEY,
  INGEST_CODE_PATTERN,
  selectExternalAlert,
  selectExternalAlertCapAlert,
} from "@/lib/admin-alerts/external-alert-rules";

const KEY_ID = "akey_1";

describe("selectExternalAlert", () => {
  test("keys the row on the key and the code, and keeps the sender severity", () => {
    const alert = selectExternalAlert({
      keyId: KEY_ID,
      body: { severity: ADMIN_ALERT_SEVERITIES.ERROR, code: "backup.failed", details: { attempts: 3 } },
    });

    expect(alert).toEqual({
      kind: "external_alert",
      severity: ADMIN_ALERT_SEVERITIES.ERROR,
      subjectId: KEY_ID,
      occurrenceId: `${KEY_ID}:backup.failed`,
      details: { attempts: 3, code: "backup.failed" },
    });
  });

  test("a sender occurrence id opens its own row, and two keys never share one", () => {
    const body = { severity: ADMIN_ALERT_SEVERITIES.WARNING, code: "disk.full" };
    const plain = buildAlertDedupeKey(selectExternalAlert({ keyId: KEY_ID, body }));
    const withOccurrence = selectExternalAlert({ keyId: KEY_ID, body: { ...body, occurrenceId: "sda1" } });

    expect(withOccurrence.occurrenceId).toBe(`${KEY_ID}:disk.full:sda1`);
    expect(buildAlertDedupeKey(withOccurrence)).not.toBe(plain);
    expect(buildAlertDedupeKey(selectExternalAlert({ keyId: "akey_2", body }))).not.toBe(plain);
  });

  test("passes the day window through", () => {
    const alert = selectExternalAlert({
      keyId: KEY_ID,
      body: { severity: ADMIN_ALERT_SEVERITIES.WARNING, code: "x", dedupeWindow: ADMIN_ALERT_DEDUPE_WINDOWS.DAY },
    });

    expect(alert.dedupeWindow).toBe(ADMIN_ALERT_DEDUPE_WINDOWS.DAY);
  });

  test("the server code wins over a sender detail with the same name", () => {
    const alert = selectExternalAlert({
      keyId: KEY_ID,
      body: { severity: ADMIN_ALERT_SEVERITIES.WARNING, code: "real", details: { code: "forged" } },
    });

    expect(alert.details?.code).toBe("real");
  });
});

// The cap itself is a condition of the insert (`ingest-external-alert.ts`). The integration test
// tests it against D1.
describe("the unread cap alert", () => {
  test("records one internal warning a day for the key, with the cap", () => {
    expect(selectExternalAlertCapAlert({ keyId: KEY_ID })).toMatchObject({
      kind: "external_alert_cap_reached",
      subjectId: KEY_ID,
      details: { cap: EXTERNAL_ALERT_UNREAD_CAP_PER_KEY },
      dedupeWindow: ADMIN_ALERT_DEDUPE_WINDOWS.DAY,
    });
  });
});

describe("INGEST_CODE_PATTERN", () => {
  test.each(["a", "backup.failed", "disk_full-2", "x".repeat(64)])("accepts %s", (code) => {
    expect(INGEST_CODE_PATTERN.test(code)).toBe(true);
  });

  test.each(["", "Upper", "has space", "a:b", "x".repeat(65), "line\nbreak"])("refuses %j", (code) => {
    expect(INGEST_CODE_PATTERN.test(code)).toBe(false);
  });
});
