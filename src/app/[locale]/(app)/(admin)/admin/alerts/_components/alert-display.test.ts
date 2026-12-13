import { describe, expect, it } from "vitest";

import { ADMIN_ALERT_KINDS } from "@/lib/admin-alerts/alert-kinds";

import { formatAlertDetails, selectAlertOrigin } from "./alert-display";

describe("formatAlertDetails", () => {
  it("returns null when there are no details", () => {
    expect(formatAlertDetails(null)).toBeNull();
    expect(formatAlertDetails({})).toBeNull();
  });

  it("joins numbers and codes in one line", () => {
    expect(formatAlertDetails({ attempts: 2, code: "card_declined" })).toBe(
      "attempts: 2 · code: card_declined",
    );
  });

  it("shows the first entries and counts the rest", () => {
    const details = Object.fromEntries(
      Array.from({ length: 7 }, (_, index) => [`key${index}`, index]),
    );
    const line = formatAlertDetails(details);
    const shownCount = (line?.match(/key\d+:/g) ?? []).length;

    expect(line).toMatch(new RegExp(`\\+${7 - shownCount} more$`));
    expect(shownCount).toBeGreaterThan(0);
    expect(shownCount).toBeLessThan(7);
  });
});

describe("selectAlertOrigin", () => {
  const ingestSubject = ADMIN_ALERT_KINDS.external_alert.subjectType;
  const heartbeatSubject = ADMIN_ALERT_KINDS.heartbeat_failed.subjectType;

  it("shows the code and the key name of an external alert, and leaves the code out of the details", () => {
    expect(selectAlertOrigin({
      subjectType: ingestSubject,
      subjectKeyName: "backup server",
      details: { code: "backup.failed", size: 3 },
    })).toEqual({ originLine: "Code: backup.failed · Key: backup server", detailsLine: "size: 3" });
  });

  it("names a deleted key", () => {
    expect(selectAlertOrigin({ subjectType: ingestSubject, subjectKeyName: null, details: null }).originLine)
      .toBe("Key: deleted key");
  });

  it("shows the check name of a heartbeat alert", () => {
    expect(selectAlertOrigin({
      subjectType: heartbeatSubject,
      subjectKeyName: null,
      details: { check: "nightly", exitCode: 2 },
    })).toEqual({ originLine: "Check: nightly", detailsLine: "exitCode: 2" });
  });

  it("keeps the details line of an internal alert", () => {
    expect(selectAlertOrigin({
      subjectType: ADMIN_ALERT_KINDS.payment_failed.subjectType,
      subjectKeyName: null,
      details: { attemptCount: 2 },
    })).toEqual({ originLine: null, detailsLine: "attemptCount: 2" });
  });
});
