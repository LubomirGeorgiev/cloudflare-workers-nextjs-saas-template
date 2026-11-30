import { ADMIN_ALERT_SEVERITIES } from "@/lib/admin-alerts/alert-kinds";
import {
  ADMIN_ALERT_BULK_READ_TARGETS,
  ADMIN_ALERT_CURSOR_MAX_LENGTH,
  ADMIN_ALERT_LIST_STATES,
} from "@/lib/admin-alerts/alert-rules";
import { maxString, v } from "@/lib/validation";
import { idField, teamIdField } from "@/schemas/fields";

/** The list filters. The admin API query schema spreads them and adds its own `limit`. */
export const adminAlertListFilterFields = {
  severity: v.optional(v.picklist(Object.values(ADMIN_ALERT_SEVERITIES))),
  teamId: v.optional(teamIdField()),
  state: v.optional(v.picklist(Object.values(ADMIN_ALERT_LIST_STATES)), ADMIN_ALERT_LIST_STATES.ALL),
  cursor: v.optional(maxString(ADMIN_ALERT_CURSOR_MAX_LENGTH)),
};

// `count` is the value the caller saw. A new occurrence changes it, and the mark then refuses.
export const markAdminAlertReadSchema = v.object({
  alertId: idField("Alert ID is required"),
  count: v.pipe(v.number(), v.integer(), v.minValue(1)),
});

// No default target: an empty or misspelled body must not mark every alert read.
export const markAllAdminAlertsReadSchema = v.strictObject({
  severity: v.picklist(Object.values(ADMIN_ALERT_BULK_READ_TARGETS)),
});
