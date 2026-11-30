import "server-only";

import { Hono } from "hono";

import { ADMIN_API_TAGS } from "@/api/admin/openapi-document";
import { adminOperation } from "@/api/admin/operation";
import { apiValidator } from "@/api/middleware/problem-json";
import { conflictResponse, jsonResponse } from "@/api/openapi";
import type { ApiEnv } from "@/api/types";
import { DEFAULT_LOCALE } from "@/i18n/config";
import { ActionError } from "@/lib/action-error";
import {
  countUnreadAdminAlerts,
  listAdminAlerts,
  markAdminAlertRead,
  markAllAdminAlertsRead,
  type AdminAlertListItem,
} from "@/lib/admin-alerts/admin-alerts";
import { ADMIN_ALERT_KINDS, ADMIN_ALERT_SEVERITIES } from "@/lib/admin-alerts/alert-kinds";
import {
  ADMIN_ALERT_LIST_DEFAULT_LIMIT,
  ADMIN_ALERT_LIST_MAX_LIMIT,
  MARK_ADMIN_ALERT_READ_RESULTS,
} from "@/lib/admin-alerts/alert-rules";
import { requirePrincipal } from "@/lib/api/principal";
import { v } from "@/lib/validation";
import { markAllAdminAlertsReadSchema } from "@/schemas/admin-alerts.schema";
import {
  adminAlertListSchema,
  adminAlertSchema,
  adminAlertUnreadCountSchema,
  adminListAlertsQuerySchema,
  adminMarkAlertReadBodySchema,
  adminMarkAlertReadParamSchema,
  adminMarkAlertReadResultSchema,
  adminMarkAllAlertsReadResultSchema,
} from "@/schemas/api/admin.schema";
import { absoluteLocalizedUrl } from "@/utils/i18n-urls";

// Each handler calls one service function from `src/lib/admin-alerts/admin-alerts.ts`.

const KNOWN_KINDS = Object.keys(ADMIN_ALERT_KINDS).map((kind) => `\`${kind}\``).join(", ");

function toAlertResponse(alert: AdminAlertListItem): v.InferOutput<typeof adminAlertSchema> {
  return {
    id: alert.id,
    kind: alert.kind,
    severity: alert.severity,
    title: alert.title,
    subjectType: alert.subjectType,
    subjectId: alert.subjectId,
    teamId: alert.teamId,
    count: alert.count,
    firstSeenAt: alert.firstSeenAt.toISOString(),
    lastSeenAt: alert.lastSeenAt.toISOString(),
    readAt: alert.readAt ? alert.readAt.toISOString() : null,
    details: alert.details ?? null,
    // The admin panel is English only, so the default locale gives its canonical URL.
    adminUrl: absoluteLocalizedUrl({ pathname: alert.href, locale: DEFAULT_LOCALE }),
  };
}

export const adminAlertRoutes = new Hono<ApiEnv>()
  .get(
    "/alerts",
    ...adminOperation({
      operationId: "adminListAlerts",
      tags: [ADMIN_API_TAGS.alerts],
      summary: "List the staff alerts",
      description:
        "Lists the staff alerts: errors and warnings that a staff member must act on, such as a " +
        "failed Stripe webhook, a failed scheduled job, or an opened dispute. Unread alerts come " +
        "first, then the newest `lastSeenAt`. One alert holds all repeats of the same failure: " +
        "`count` is the number of times it occurred. Filters:\n" +
        "- `severity`: `error` or `warning`. Omit it for both.\n" +
        "- `teamId`: only the alerts of one team. Omit it for all teams and the alerts without a team.\n" +
        "- `state`: `unread`, `read`, or `all` (the default).\n" +
        `- \`limit\`: 1 to ${ADMIN_ALERT_LIST_MAX_LIMIT}, default ${ADMIN_ALERT_LIST_DEFAULT_LIMIT}.\n` +
        "- `cursor`: the `nextCursor` of the page before. A cursor that is not valid starts at " +
        "the first page.\n\n" +
        "`nextCursor` is null on the last page. `adminUrl` is the admin panel page of the " +
        "subject, for a person to open. `details` holds only numbers and short codes. Known " +
        `kinds: ${KNOWN_KINDS}. This operation changes nothing.`,
      scope: "admin:alerts:read",
      responses: {
        200: jsonResponse({ description: "A page of alerts.", schema: adminAlertListSchema }),
      },
    }),
    apiValidator("query", adminListAlertsQuerySchema),
    async (c) => {
      const page = await listAdminAlerts(c.req.valid("query"));

      return c.json({
        alerts: page.alerts.map(toAlertResponse),
        nextCursor: page.nextCursor,
      } satisfies v.InferOutput<typeof adminAlertListSchema>);
    },
  )
  .get(
    "/alerts/unread-count",
    ...adminOperation({
      operationId: "adminCountUnreadAlerts",
      tags: [ADMIN_API_TAGS.alerts],
      summary: "Count the unread staff alerts",
      description:
        "Returns `total`, the number of unread alerts, and `errors`, the number of unread alerts " +
        "with the `error` severity. Use it to check if new alerts need action before you call " +
        "adminListAlerts. Takes no arguments and changes nothing.",
      scope: "admin:alerts:read",
      responses: {
        200: jsonResponse({
          description: "The unread alert counts.",
          schema: adminAlertUnreadCountSchema,
        }),
      },
    }),
    async (c) => {
      const counts = await countUnreadAdminAlerts();

      return c.json({
        total: counts.total,
        errors: counts.bySeverity[ADMIN_ALERT_SEVERITIES.ERROR],
      } satisfies v.InferOutput<typeof adminAlertUnreadCountSchema>);
    },
  )
  .post(
    "/alerts/:alertId/read",
    ...adminOperation({
      operationId: "adminMarkAlertRead",
      tags: [ADMIN_API_TAGS.alerts],
      summary: "Mark one staff alert as read",
      description:
        "Marks one alert as read for all staff, and records the caller as the reader. Mark an " +
        "alert read only after you act on it or decide that no action is necessary. Send the " +
        "`count` of the alert as you saw it in adminListAlerts. A new occurrence of the same " +
        "failure adds to `count` and makes the alert unread again. If `count` changed, the alert " +
        "stays unread and the operation returns `CONFLICT`: list the alerts again, read the new " +
        "occurrence, then retry with the new `count`. An alert that is already read stays " +
        "unchanged and keeps its first reader: `alreadyRead` is true, so you can retry safely. " +
        "Returns `NOT_FOUND` for an unknown `alertId`.",
      scope: "admin:alerts:write",
      responses: {
        200: jsonResponse({
          description: "The alert is read.",
          schema: adminMarkAlertReadResultSchema,
        }),
        ...conflictResponse("The alert occurred again after the caller read its `count`."),
      },
    }),
    apiValidator("param", adminMarkAlertReadParamSchema),
    apiValidator("json", adminMarkAlertReadBodySchema),
    async (c) => {
      const { alertId } = c.req.valid("param");
      const { count } = c.req.valid("json");
      const result = await markAdminAlertRead({ alertId, count, userId: requirePrincipal().userId });

      if (result === MARK_ADMIN_ALERT_READ_RESULTS.NOT_FOUND) {
        throw new ActionError("NOT_FOUND", "No alert exists with that id.");
      }

      if (result === MARK_ADMIN_ALERT_READ_RESULTS.COUNT_CHANGED) {
        throw new ActionError(
          "CONFLICT",
          "The alert occurred again after you read it, so it stays unread. List the alerts " +
            "again, then retry with the new `count`.",
        );
      }

      return c.json({
        id: alertId,
        alreadyRead: result === MARK_ADMIN_ALERT_READ_RESULTS.ALREADY_READ,
      } satisfies v.InferOutput<typeof adminMarkAlertReadResultSchema>);
    },
  )
  .post(
    "/alerts/read-all",
    ...adminOperation({
      operationId: "adminMarkAllAlertsRead",
      tags: [ADMIN_API_TAGS.alerts],
      summary: "Mark all unread staff alerts as read",
      description:
        "Marks the unread alerts as read for all staff, and records the caller as the reader. " +
        "The JSON body must name the target: `{\"severity\":\"all\"}` for every unread alert, " +
        "or `{\"severity\":\"error\"}` or `{\"severity\":\"warning\"}` for one severity. An " +
        "empty body or an unknown key returns `INPUT_PARSE_ERROR` and changes nothing. Returns " +
        "`markedCount`, the number of alerts that changed. Alerts that were already read do not " +
        "change.",
      scope: "admin:alerts:write",
      responses: {
        200: jsonResponse({
          description: "How many alerts were marked read.",
          schema: adminMarkAllAlertsReadResultSchema,
        }),
      },
    }),
    apiValidator("json", markAllAdminAlertsReadSchema),
    async (c) => {
      const { severity } = c.req.valid("json");
      const markedCount = await markAllAdminAlertsRead({
        userId: requirePrincipal().userId,
        target: severity,
      });

      return c.json({ markedCount } satisfies v.InferOutput<typeof adminMarkAllAlertsReadResultSchema>);
    },
  );
