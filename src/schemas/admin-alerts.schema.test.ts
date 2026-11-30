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
import { v } from "@/lib/validation";
import { markAdminAlertReadSchema, markAllAdminAlertsReadSchema } from "@/schemas/admin-alerts.schema";
import { adminListAlertsQuerySchema } from "@/schemas/api/admin.schema";

describe("adminListAlertsQuerySchema", () => {
  test("fills the default state and limit", () => {
    expect(v.parse(adminListAlertsQuerySchema, {})).toEqual({
      state: ADMIN_ALERT_LIST_STATES.ALL,
      limit: ADMIN_ALERT_LIST_DEFAULT_LIMIT,
    });
  });

  test("refuses a limit over the max, a long cursor or team id, and an unknown severity", () => {
    const refused = [
      { limit: String(ADMIN_ALERT_LIST_MAX_LIMIT + 1) },
      { cursor: "x".repeat(ADMIN_ALERT_CURSOR_MAX_LENGTH + 1) },
      { teamId: "x".repeat(ID_MAX_LENGTH + 1) },
      { severity: "info" },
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
      .toEqual({ severity: ADMIN_ALERT_BULK_READ_TARGETS.ALL });
    expect(v.parse(markAllAdminAlertsReadSchema, { severity: ADMIN_ALERT_SEVERITIES.ERROR }))
      .toEqual({ severity: ADMIN_ALERT_SEVERITIES.ERROR });
  });

  test("refuses an empty body, an unknown target, and an unknown key", () => {
    for (const body of [{}, { severity: "info" }, { severity: ADMIN_ALERT_BULK_READ_TARGETS.ALL, extra: 1 }]) {
      expect(v.safeParse(markAllAdminAlertsReadSchema, body).success).toBe(false);
    }
  });
});
