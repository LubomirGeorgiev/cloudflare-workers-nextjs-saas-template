import { describe, expect, test } from "vitest";

import {
  ADMIN_API_DOCS_PATH,
  ADMIN_HEARTBEATS_PATH,
  ADMIN_JOBS_PATH,
  ADMIN_SYSTEM_PATH,
  ADMIN_TEAMS_PATH,
  ADMIN_USERS_LIST_PATH,
  ADMIN_USERS_PATH,
  DAY_IN_MS,
} from "@/constants";
import {
  ADMIN_ALERT_KINDS,
  ADMIN_ALERT_SEVERITIES,
  ADMIN_ALERT_SOURCES,
  ADMIN_ALERT_SUBJECT_TYPES,
  type AdminAlertKind,
} from "@/lib/admin-alerts/alert-kinds";
import {
  ADMIN_ALERT_DEDUPE_WINDOWS,
  ADMIN_ALERT_LOG_EVENT,
  READ_ADMIN_ALERT_RETENTION_DAYS,
  UNREAD_WARNING_ADMIN_ALERT_RETENTION_DAYS,
  boundAlertDetails,
  buildAdminAlertLogLine,
  buildAlertDedupeKey,
  decodeAlertCursor,
  encodeAlertCursor,
  formatUnreadBadgeCount,
  selectAlertHref,
  selectAlertSeverity,
  selectAlertTitle,
  selectExpiredAlertCutoffs,
} from "@/lib/admin-alerts/alert-rules";

const NOW = new Date("2026-11-30T13:45:00.000Z");
const [KIND] = Object.keys(ADMIN_ALERT_KINDS) as AdminAlertKind[];

describe("buildAlertDedupeKey", () => {
  test("gives the same key for the same kind and subject", () => {
    const first = buildAlertDedupeKey({ kind: KIND, subjectId: "team_1" });
    const second = buildAlertDedupeKey({ kind: KIND, subjectId: "team_1" });

    expect(first).toBe(second);
    expect(first).not.toBe(buildAlertDedupeKey({ kind: KIND, subjectId: "team_2" }));
    expect(first).not.toBe(buildAlertDedupeKey({ kind: KIND, subjectId: null }));
  });

  test("gives a new key for each UTC day when the day window is set", () => {
    const nextDay = new Date(NOW.getTime() + DAY_IN_MS);
    const day = (now: Date) => buildAlertDedupeKey({
      kind: KIND,
      subjectId: null,
      window: ADMIN_ALERT_DEDUPE_WINDOWS.DAY,
      now,
    });

    expect(day(NOW)).not.toBe(day(nextDay));
    expect(day(NOW)).toBe(day(new Date("2026-11-30T00:00:00.000Z")));
    expect(day(NOW)).not.toBe(buildAlertDedupeKey({ kind: KIND, subjectId: null, now: NOW }));
  });

  test("uses the occurrence id in place of the subject id", () => {
    const first = buildAlertDedupeKey({ kind: KIND, subjectId: "team_1", occurrenceId: "dp_1" });

    expect(first).toBe(buildAlertDedupeKey({ kind: KIND, subjectId: "team_1", occurrenceId: "dp_1" }));
    expect(first).not.toBe(buildAlertDedupeKey({ kind: KIND, subjectId: "team_1", occurrenceId: "dp_2" }));
    expect(first).toBe(buildAlertDedupeKey({ kind: KIND, subjectId: null, occurrenceId: "dp_1" }));
  });
});

describe("selectAlertHref", () => {
  test("links each subject type to its admin page", () => {
    expect(selectAlertHref({ subjectType: ADMIN_ALERT_SUBJECT_TYPES.TEAM, subjectId: "team_1" }))
      .toBe(`${ADMIN_TEAMS_PATH}/team_1`);
    expect(selectAlertHref({ subjectType: ADMIN_ALERT_SUBJECT_TYPES.USER, subjectId: "usr_1" }))
      .toBe(`${ADMIN_USERS_PATH}/usr_1`);
    expect(selectAlertHref({ subjectType: ADMIN_ALERT_SUBJECT_TYPES.SCHEDULED_JOB, subjectId: "email_send" }))
      .toBe(ADMIN_JOBS_PATH);
    expect(selectAlertHref({ subjectType: ADMIN_ALERT_SUBJECT_TYPES.SYSTEM, subjectId: null }))
      .toBe(ADMIN_SYSTEM_PATH);
    expect(selectAlertHref({ subjectType: ADMIN_ALERT_SUBJECT_TYPES.INGEST_KEY, subjectId: "akey_1" }))
      .toBe(ADMIN_API_DOCS_PATH);
    expect(selectAlertHref({ subjectType: ADMIN_ALERT_SUBJECT_TYPES.HEARTBEAT_CHECK, subjectId: "hbc_1" }))
      .toBe(ADMIN_HEARTBEATS_PATH);
  });

  test("falls back to the list page when the subject has no id", () => {
    expect(selectAlertHref({ subjectType: ADMIN_ALERT_SUBJECT_TYPES.TEAM, subjectId: null }))
      .toBe(ADMIN_TEAMS_PATH);
    expect(selectAlertHref({ subjectType: ADMIN_ALERT_SUBJECT_TYPES.USER, subjectId: null }))
      .toBe(ADMIN_USERS_LIST_PATH);
  });

  test("encodes the subject id as one path segment", () => {
    expect(selectAlertHref({ subjectType: ADMIN_ALERT_SUBJECT_TYPES.TEAM, subjectId: "a/b?c" }))
      .toBe(`${ADMIN_TEAMS_PATH}/${encodeURIComponent("a/b?c")}`);
  });
});

describe("selectAlertSeverity", () => {
  const kinds = Object.keys(ADMIN_ALERT_KINDS) as AdminAlertKind[];
  const senderKinds = kinds.filter((kind) => "severityFromSender" in ADMIN_ALERT_KINDS[kind]);
  const fixedKinds = kinds.filter((kind) => !("severityFromSender" in ADMIN_ALERT_KINDS[kind]));

  test("a fixed kind keeps its registry severity, whatever the caller sends", () => {
    for (const kind of fixedKinds) {
      for (const severity of Object.values(ADMIN_ALERT_SEVERITIES)) {
        expect(selectAlertSeverity({ kind, severity })).toBe(ADMIN_ALERT_KINDS[kind].severity);
      }
    }
  });

  test("a sender kind takes the sender severity, and falls back to the registry", () => {
    for (const kind of senderKinds) {
      for (const severity of Object.values(ADMIN_ALERT_SEVERITIES)) {
        expect(selectAlertSeverity({ kind, severity })).toBe(severity);
      }
      expect(selectAlertSeverity({ kind })).toBe(ADMIN_ALERT_KINDS[kind].severity);
    }
  });
});

describe("selectAlertTitle", () => {
  test("reads the registry title, and shows an unknown kind as itself", () => {
    expect(selectAlertTitle(KIND)).toBe(ADMIN_ALERT_KINDS[KIND].title);
    expect(selectAlertTitle("removed_kind")).toBe("removed_kind");
    expect(selectAlertTitle("toString")).toBe("toString");
  });
});

describe("selectExpiredAlertCutoffs", () => {
  test("puts each cutoff its retention period before now", () => {
    const { readBefore, unreadWarningBefore } = selectExpiredAlertCutoffs({ now: NOW });

    expect(NOW.getTime() - readBefore.getTime()).toBe(READ_ADMIN_ALERT_RETENTION_DAYS * DAY_IN_MS);
    expect(NOW.getTime() - unreadWarningBefore.getTime())
      .toBe(UNREAD_WARNING_ADMIN_ALERT_RETENTION_DAYS * DAY_IN_MS);
    expect(unreadWarningBefore.getTime()).toBeLessThan(readBefore.getTime());
  });
});

describe("boundAlertDetails", () => {
  test("keeps finite numbers and short codes, and drops the rest", () => {
    expect(boundAlertDetails({
      attempts: 3,
      statusCode: 502,
      code: "card_declined",
      long: "x".repeat(65),
      notFinite: Number.NaN,
    })).toEqual({ attempts: 3, statusCode: 502, code: "card_declined" });
  });

  test("returns null when nothing is left", () => {
    expect(boundAlertDetails(undefined)).toBeNull();
    expect(boundAlertDetails({})).toBeNull();
  });

  test("keeps at most a fixed number of entries", () => {
    const many = Object.fromEntries(Array.from({ length: 50 }, (_, index) => [`k${index}`, index]));

    expect(Object.keys(boundAlertDetails(many) ?? {}).length).toBeLessThan(50);
  });
});

describe("buildAdminAlertLogLine", () => {
  test("writes one JSON object with the fields a telemetry query filters on", () => {
    const line = buildAdminAlertLogLine({
      kind: KIND,
      severity: ADMIN_ALERT_SEVERITIES.ERROR,
      subjectType: ADMIN_ALERT_SUBJECT_TYPES.TEAM,
      subjectId: "team_1",
      teamId: "team_1",
      details: { attempts: 2 },
    });

    expect(JSON.parse(line)).toEqual({
      event: ADMIN_ALERT_LOG_EVENT,
      kind: KIND,
      severity: ADMIN_ALERT_SEVERITIES.ERROR,
      subjectType: ADMIN_ALERT_SUBJECT_TYPES.TEAM,
      subjectId: "team_1",
      teamId: "team_1",
      details: { attempts: 2 },
    });
    expect(line).not.toContain("\n");
  });
});

describe("alert cursor", () => {
  test("decodes what it encodes", () => {
    const cursor = { isRead: true, lastSeenAt: NOW, id: "aal_a.b-c_d" };

    expect(decodeAlertCursor(encodeAlertCursor(cursor))).toEqual(cursor);
  });

  test("returns null for a cursor it did not write", () => {
    expect(decodeAlertCursor("")).toBeNull();
    expect(decodeAlertCursor("2.123.aal_x")).toBeNull();
    expect(decodeAlertCursor("0.not-a-number.aal_x")).toBeNull();
    expect(decodeAlertCursor("0.123.")).toBeNull();
    expect(decodeAlertCursor("0..aal_x")).toBeNull();
  });

  test("returns null for a safe integer outside the Date range", () => {
    expect(decodeAlertCursor(`0.${Number.MAX_SAFE_INTEGER}.aal_x`)).toBeNull();
  });
});

describe("formatUnreadBadgeCount", () => {
  test("shows small counts as they are", () => {
    expect(formatUnreadBadgeCount(7)).toBe("7");
  });

  test("caps large counts", () => {
    const capped = formatUnreadBadgeCount(100_000);

    expect(capped.endsWith("+")).toBe(true);
    expect(Number(capped.slice(0, -1))).toBeLessThan(100_000);
  });
});

describe("ADMIN_ALERT_KINDS", () => {
  test("gives every kind a known severity, subject type, and source", () => {
    const severities: ReadonlySet<string> = new Set(Object.values(ADMIN_ALERT_SEVERITIES));
    const subjectTypes: ReadonlySet<string> = new Set(Object.values(ADMIN_ALERT_SUBJECT_TYPES));
    const sources: ReadonlySet<string> = new Set(Object.values(ADMIN_ALERT_SOURCES));

    for (const definition of Object.values(ADMIN_ALERT_KINDS)) {
      expect(severities.has(definition.severity)).toBe(true);
      expect(subjectTypes.has(definition.subjectType)).toBe(true);
      expect(sources.has(definition.source)).toBe(true);
      expect(definition.title.length).toBeGreaterThan(0);
    }
  });
});
