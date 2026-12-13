import {
  ADMIN_ALERT_KINDS,
  ADMIN_ALERT_SEVERITIES,
  ADMIN_ALERT_SOURCES,
  type AdminAlertKind,
} from "@/lib/admin-alerts/alert-kinds";
import {
  ADMIN_ALERT_COMMENT_FILTERS,
  ADMIN_ALERT_LAST_SEEN_WINDOWS,
  ADMIN_ALERT_SEARCH_MAX_LENGTH,
} from "@/lib/admin-alerts/alert-list-filter";
import {
  ADMIN_ALERT_BULK_READ_TARGETS,
  ADMIN_ALERT_CURSOR_MAX_LENGTH,
  ADMIN_ALERT_LIST_STATES,
} from "@/lib/admin-alerts/alert-rules";
import { encodeValidationMessage, maxString, v } from "@/lib/validation";
import { idField, teamIdField } from "@/schemas/fields";

/** The list filters. The admin API query schema spreads them and adds its own `limit`. */
export const adminAlertListFilterFields = {
  severity: v.optional(v.picklist(Object.values(ADMIN_ALERT_SEVERITIES))),
  teamId: v.optional(teamIdField()),
  state: v.optional(v.picklist(Object.values(ADMIN_ALERT_LIST_STATES)), ADMIN_ALERT_LIST_STATES.ALL),
  cursor: v.optional(maxString(ADMIN_ALERT_CURSOR_MAX_LENGTH)),
  source: v.optional(v.picklist(Object.values(ADMIN_ALERT_SOURCES))),
  kind: v.optional(v.picklist(Object.keys(ADMIN_ALERT_KINDS) as AdminAlertKind[])),
  subjectId: v.optional(idField()),
  comments: v.optional(v.picklist(Object.values(ADMIN_ALERT_COMMENT_FILTERS)), ADMIN_ALERT_COMMENT_FILTERS.ANY),
  lastSeen: v.optional(v.picklist(Object.values(ADMIN_ALERT_LAST_SEEN_WINDOWS))),
  // Trim before the length check, as the page does. A blank value means no search (`selectAlertSearchText`).
  q: v.optional(v.pipe(
    v.string(),
    v.trim(),
    v.maxLength(ADMIN_ALERT_SEARCH_MAX_LENGTH, encodeValidationMessage("maxLength", { max: ADMIN_ALERT_SEARCH_MAX_LENGTH })),
  )),
};

// `count` is the value the caller saw. A new occurrence changes it, and the mark then refuses.
export const markAdminAlertReadSchema = v.object({
  alertId: idField("Alert ID is required"),
  count: v.pipe(v.number(), v.integer(), v.minValue(1)),
});

// No default target: an empty or misspelled body must not mark every alert read. The other fields
// are the list filters, without state, team, and cursor: a bulk read marks only unread rows.
export const markAllAdminAlertsReadSchema = v.strictObject({
  severity: v.picklist(Object.values(ADMIN_ALERT_BULK_READ_TARGETS)),
  source: adminAlertListFilterFields.source,
  kind: adminAlertListFilterFields.kind,
  subjectId: adminAlertListFilterFields.subjectId,
  comments: adminAlertListFilterFields.comments,
  lastSeen: adminAlertListFilterFields.lastSeen,
  q: adminAlertListFilterFields.q,
});
