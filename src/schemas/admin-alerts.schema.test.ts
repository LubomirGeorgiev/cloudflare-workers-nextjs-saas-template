import { describe, expect, test } from "vitest";

import { ID_MAX_LENGTH } from "@/constants";
import { ADMIN_ALERT_SEVERITIES } from "@/lib/admin-alerts/alert-kinds";
import {
  ADMIN_ALERT_BULK_READ_TARGETS,
  ADMIN_ALERT_CURSOR_MAX_LENGTH,
  ADMIN_ALERT_LIST_DEFAULT_LIMIT,
  ADMIN_ALERT_LIST_MAX_LIMIT,
  ADMIN_ALERT_LIST_STATES,
} from "@/lib/admin-alerts/alert-rules";
import {
  ADMIN_ALERT_COMMENT_FILTERS,
  ADMIN_ALERT_SEARCH_MAX_LENGTH,
} from "@/lib/admin-alerts/alert-list-filter";
import { v } from "@/lib/validation";
import { markAdminAlertReadSchema, markAllAdminAlertsReadSchema } from "@/schemas/admin-alerts.schema";
import { adminListAlertsQuerySchema } from "@/schemas/api/admin.schema";

describe("adminListAlertsQuerySchema", () => {
  test("fills the default state, comment filter, and limit", () => {
    expect(v.parse(adminListAlertsQuerySchema, {})).toEqual({
      state: ADMIN_ALERT_LIST_STATES.ALL,
      comments: ADMIN_ALERT_COMMENT_FILTERS.ANY,
      limit: ADMIN_ALERT_LIST_DEFAULT_LIMIT,
    });
  });

  test("trims the search text", () => {
    expect(v.parse(adminListAlertsQuerySchema, { q: "  nas-01 " }).q).toBe("nas-01");
  });

  test("checks the length of the search text after the trim", () => {
    const longest = "x".repeat(ADMIN_ALERT_SEARCH_MAX_LENGTH);

    expect(v.parse(adminListAlertsQuerySchema, { q: `   ${longest}   ` }).q).toBe(longest);
  });

  test("refuses a limit over the max, a long string, and an unknown choice", () => {
    const refused = [
      { limit: String(ADMIN_ALERT_LIST_MAX_LIMIT + 1) },
      { cursor: "x".repeat(ADMIN_ALERT_CURSOR_MAX_LENGTH + 1) },
      { teamId: "x".repeat(ID_MAX_LENGTH + 1) },
      { severity: "info" },
      { q: "x".repeat(ADMIN_ALERT_SEARCH_MAX_LENGTH + 1) },
      { subjectId: "x".repeat(ID_MAX_LENGTH + 1) },
      { source: "elsewhere" },
      { kind: "no_such_kind" },
      { comments: "mentions_you" },
      { lastSeen: "1y" },
    ];

    for (const query of refused) {
      expect(v.safeParse(adminListAlertsQuerySchema, query).success).toBe(false);
    }
  });
});

describe("markAdminAlertReadSchema", () => {
  test("needs an alert id within the id limit and the count the caller saw", () => {
    expect(v.safeParse(markAdminAlertReadSchema, { alertId: "aal_1", count: 1 }).success).toBe(true);
    expect(v.safeParse(markAdminAlertReadSchema, { alertId: "aal_1" }).success).toBe(false);
    expect(v.safeParse(markAdminAlertReadSchema, { alertId: "aal_1", count: 0 }).success).toBe(false);
    expect(v.safeParse(markAdminAlertReadSchema, { alertId: "", count: 1 }).success).toBe(false);
    expect(v.safeParse(markAdminAlertReadSchema, { alertId: "x".repeat(ID_MAX_LENGTH + 1), count: 1 }).success)
      .toBe(false);
  });
});

describe("markAllAdminAlertsReadSchema", () => {
  test("needs an explicit target", () => {
    expect(v.parse(markAllAdminAlertsReadSchema, { severity: ADMIN_ALERT_BULK_READ_TARGETS.ALL }))
      .toEqual({ severity: ADMIN_ALERT_BULK_READ_TARGETS.ALL, comments: ADMIN_ALERT_COMMENT_FILTERS.ANY });
    expect(v.parse(markAllAdminAlertsReadSchema, { severity: ADMIN_ALERT_SEVERITIES.ERROR }))
      .toEqual({ severity: ADMIN_ALERT_SEVERITIES.ERROR, comments: ADMIN_ALERT_COMMENT_FILTERS.ANY });
  });

  test("refuses an empty body, an unknown target, and an unknown key", () => {
    for (const body of [{}, { severity: "info" }, { severity: ADMIN_ALERT_BULK_READ_TARGETS.ALL, extra: 1 }]) {
      expect(v.safeParse(markAllAdminAlertsReadSchema, body).success).toBe(false);
    }
  });

  // The fields are the list fields, so the list rules apply.
  test("takes the list filters and trims the search text", () => {
    const parsed = v.parse(markAllAdminAlertsReadSchema, {
      severity: ADMIN_ALERT_BULK_READ_TARGETS.ALL,
      q: "  nas-01 ",
      comments: ADMIN_ALERT_COMMENT_FILTERS.MENTIONS_ME,
    });

    expect(parsed.q).toBe("nas-01");
    expect(parsed.comments).toBe(ADMIN_ALERT_COMMENT_FILTERS.MENTIONS_ME);
  });

  test("refuses a list filter value that the list refuses, and the list-only fields", () => {
    const refused = [
      { q: "x".repeat(ADMIN_ALERT_SEARCH_MAX_LENGTH + 1) },
      { subjectId: "x".repeat(ID_MAX_LENGTH + 1) },
      { source: "elsewhere" },
      { kind: "no_such_kind" },
      { comments: "mentions_you" },
      { lastSeen: "1y" },
      { state: ADMIN_ALERT_LIST_STATES.UNREAD },
      { teamId: "team_1" },
      { cursor: "c" },
    ];

    for (const fields of refused) {
      expect(v.safeParse(markAllAdminAlertsReadSchema, { severity: ADMIN_ALERT_BULK_READ_TARGETS.ALL, ...fields }).success)
        .toBe(false);
    }
  });
});
