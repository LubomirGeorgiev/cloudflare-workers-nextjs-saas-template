import "server-only";

import { Hono } from "hono";

import { ADMIN_API_TAGS } from "@/api/admin/openapi-document";
import { adminOperation } from "@/api/admin/operation";
import { apiValidator } from "@/api/middleware/problem-json";
import { conflictResponse, jsonResponse } from "@/api/openapi";
import type { ApiEnv } from "@/api/types";
import { ActionError } from "@/lib/action-error";
import {
  countUnreadAdminAlerts,
  getAdminAlert,
  listAdminAlerts,
  markAdminAlertRead,
  markAllAdminAlertsRead,
  type AdminAlertListItem,
} from "@/lib/admin-alerts/admin-alerts";
import {
  addAdminAlertComment,
  deleteAdminAlertComment,
  editAdminAlertComment,
  listAdminAlertComments,
  type AdminAlertCommentView,
} from "@/lib/admin-alerts/alert-comments";
import {
  ADMIN_ALERT_COMMENT_MENTIONS_MAX,
  ADMIN_ALERT_COMMENTS_PER_ALERT_MAX,
} from "@/lib/admin-alerts/alert-comment-rules";
import { ADMIN_ALERT_KINDS, ADMIN_ALERT_SEVERITIES } from "@/lib/admin-alerts/alert-kinds";
import { absoluteAdminUrl } from "@/lib/admin-alerts/alert-links";
import {
  ADMIN_ALERT_LAST_SEEN_WINDOWS,
  ADMIN_ALERT_SEARCH_MAX_LENGTH,
} from "@/lib/admin-alerts/alert-list-filter";
import {
  ADMIN_ALERT_LIST_DEFAULT_LIMIT,
  ADMIN_ALERT_LIST_MAX_LIMIT,
  MARK_ADMIN_ALERT_READ_RESULTS,
} from "@/lib/admin-alerts/alert-rules";
import { requirePrincipal } from "@/lib/api/principal";
import { v } from "@/lib/validation";
import { markAllAdminAlertsReadSchema } from "@/schemas/admin-alerts.schema";
import {
  adminAlertCommentBodySchema,
  adminAlertCommentListSchema,
  adminAlertCommentParamSchema,
  adminAlertCommentSchema,
  adminAlertIdParamSchema,
  adminAlertListSchema,
  adminAlertSchema,
  adminAlertUnreadCountSchema,
  adminDeletedAlertCommentSchema,
  adminListAlertsQuerySchema,
  adminMarkAlertReadBodySchema,
  adminMarkAlertReadResultSchema,
  adminMarkAllAlertsReadResultSchema,
} from "@/schemas/api/admin.schema";

// Each handler calls the services in `src/lib/admin-alerts/admin-alerts.ts` and `alert-comments.ts`.

const KNOWN_KINDS = Object.keys(ADMIN_ALERT_KINDS).map((kind) => `\`${kind}\``).join(", ");
const LAST_SEEN_WINDOWS = Object.values(ADMIN_ALERT_LAST_SEEN_WINDOWS).map((window) => `\`${window}\``).join(", ");
const ALERT_NOT_FOUND_DETAIL = "No alert exists with that id.";

// The mention rules, for every comment operation that takes a body.
const MENTION_RULES =
  "Mention an admin with the token `@[<userId>]` in `body`, such as `@[usr_abc123]`. Take the user " +
  "id from a comment `author` or `mentions` entry, or from adminListUsers. Only a live admin " +
  `can be mentioned, and a comment can mention at most ${ADMIN_ALERT_COMMENT_MENTIONS_MAX} admins. ` +
  "Otherwise the operation returns `BAD_REQUEST` and names the refused tokens. A mentioned admin " +
  "gets a push and, when they opted in, an email. The notification holds no comment text.";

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
    adminUrl: absoluteAdminUrl(alert.href),
    alertUrl: alert.alertUrl,
  };
}

function toCommentResponse(comment: AdminAlertCommentView): v.InferOutput<typeof adminAlertCommentSchema> {
  return {
    id: comment.id,
    alertId: comment.alertId,
    author: { userId: comment.author.id, name: comment.author.name },
    body: comment.body,
    mentions: comment.mentions,
    createdAt: comment.createdAt.toISOString(),
    editedAt: comment.editedAt ? comment.editedAt.toISOString() : null,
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
        "- `source`: `internal` (this app found the failure) or `external` (a machine sent it, or a " +
        "heartbeat check). Omit it for both.\n" +
        "- `kind`: only the alerts of one kind. With a `source` of another kind, the list is empty.\n" +
        "- `subjectId`: only the alerts of one subject, such as an ingest key id (`akey_...`) or a " +
        "heartbeat check id (`hbc_...`). External alerts and cap alerts have the ingest key as subject.\n" +
        "- `comments`: `any` (the default), `has` (the alert has a comment), or `mentions_me` (a " +
        "comment mentions the user of this credential).\n" +
        `- \`lastSeen\`: ${LAST_SEEN_WINDOWS}. Only the alerts whose \`lastSeenAt\` is inside the window. ` +
        "Omit it for any time.\n" +
        `- \`q\`: search text, up to ${ADMIN_ALERT_SEARCH_MAX_LENGTH} characters. It is trimmed, and a ` +
        "blank value is no search. An alert matches when its `id` or `subjectId` is equal to `q`; " +
        "when each word of `q` starts a word of its kind title; or when a `details` name or value, the " +
        "ingest key name, the heartbeat check name, or a comment body holds `q`. These text matches " +
        "ignore case only for ASCII letters. `%` and `_` match only themselves. A mention in a comment matches " +
        "only by its user id, not by a name.\n" +
        `- \`limit\`: 1 to ${ADMIN_ALERT_LIST_MAX_LIMIT}, default ${ADMIN_ALERT_LIST_DEFAULT_LIMIT}.\n` +
        "- `cursor`: the `nextCursor` of the page before. A cursor that is not valid starts at " +
        "the first page.\n\n" +
        "All filters apply together (AND). `nextCursor` is null on the last page. `adminUrl` is " +
        "the admin panel page of the " +
        "subject, and `alertUrl` is the page of the alert with its comments, for a person to " +
        "open. `details` holds only numbers and short codes. Known " +
        `kinds: ${KNOWN_KINDS}. This operation changes nothing.`,
      scope: "admin:alerts:read",
      responses: {
        200: jsonResponse({ description: "A page of alerts.", schema: adminAlertListSchema }),
      },
    }),
    apiValidator("query", adminListAlertsQuerySchema),
    async (c) => {
      const page = await listAdminAlerts({ ...c.req.valid("query"), viewerUserId: requirePrincipal().userId });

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
  // After `/alerts/unread-count`: the first route that matches answers.
  .get(
    "/alerts/:alertId",
    ...adminOperation({
      operationId: "adminGetAlert",
      tags: [ADMIN_API_TAGS.alerts],
      summary: "Get one staff alert",
      description:
        "Returns one alert by its id, with the same fields as an item of adminListAlerts. Use it " +
        "to resolve an alert link: the last path segment of an `alertUrl` is the `alertId`. " +
        "Returns `NOT_FOUND` for an unknown id, also for an alert that the retention sweep " +
        "deleted. This operation changes nothing.",
      scope: "admin:alerts:read",
      responses: {
        200: jsonResponse({ description: "The alert.", schema: adminAlertSchema }),
      },
    }),
    apiValidator("param", adminAlertIdParamSchema),
    async (c) => {
      const alert = await getAdminAlert(c.req.valid("param").alertId);

      if (!alert) {
        throw new ActionError("NOT_FOUND", ALERT_NOT_FOUND_DETAIL);
      }

      return c.json(toAlertResponse(alert) satisfies v.InferOutput<typeof adminAlertSchema>);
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
    apiValidator("param", adminAlertIdParamSchema),
    apiValidator("json", adminMarkAlertReadBodySchema),
    async (c) => {
      const { alertId } = c.req.valid("param");
      const { count } = c.req.valid("json");
      const result = await markAdminAlertRead({ alertId, count, userId: requirePrincipal().userId });

      if (result === MARK_ADMIN_ALERT_READ_RESULTS.NOT_FOUND) {
        throw new ActionError("NOT_FOUND", ALERT_NOT_FOUND_DETAIL);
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
      summary: "Mark the unread staff alerts that match the filters as read",
      description:
        "Marks the unread alerts that match the filters as read for all staff, and records the " +
        "caller as the reader. The JSON body must name the target in `severity`: `all` for both " +
        "severities, or `error` or `warning` for one. The other body fields are optional, and " +
        "have the same names, values, and rules as the adminListAlerts query: `source`, `kind`, " +
        "`subjectId`, `comments`, `lastSeen`, and `q`. All of them apply together (AND). " +
        "`mentions_me` means the user of this credential. With only `severity`, every unread " +
        "alert of that target changes. To check what will change, first call adminListAlerts " +
        "with `state=unread` and the same filters. An empty body, a value that is not valid, or " +
        "an unknown key returns `INPUT_PARSE_ERROR` and changes nothing. Returns `markedCount`, " +
        "the number of alerts that changed. Alerts that were already read do not change, so a " +
        "retry is safe.",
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
      const { severity, ...filter } = c.req.valid("json");
      const markedCount = await markAllAdminAlertsRead({
        ...filter,
        target: severity,
        userId: requirePrincipal().userId,
      });

      return c.json({ markedCount } satisfies v.InferOutput<typeof adminMarkAllAlertsReadResultSchema>);
    },
  )
  .get(
    "/alerts/:alertId/comments",
    ...adminOperation({
      operationId: "adminListAlertComments",
      tags: [ADMIN_API_TAGS.alerts],
      summary: "List the comments of one staff alert",
      description:
        "Lists the comments that staff wrote on one alert, oldest first, at most " +
        `${ADMIN_ALERT_COMMENTS_PER_ALERT_MAX}. Each comment has its \`author\`, its \`body\`, and ` +
        "`editedAt`, which is null when the author did not edit it. A mention in `body` is the " +
        "token `@[<userId>]`. `mentions` gives the current name of each mentioned user who is a " +
        "live admin now. A token that is not in `mentions` is a user who is no longer an admin. " +
        "Returns `NOT_FOUND` for an unknown `alertId`. This operation changes nothing.",
      scope: "admin:alerts:read",
      responses: {
        200: jsonResponse({ description: "The comments of the alert.", schema: adminAlertCommentListSchema }),
      },
    }),
    apiValidator("param", adminAlertIdParamSchema),
    async (c) => {
      const { alertId } = c.req.valid("param");
      const [alert, comments] = await Promise.all([getAdminAlert(alertId), listAdminAlertComments({ alertId })]);

      if (!alert) {
        throw new ActionError("NOT_FOUND", ALERT_NOT_FOUND_DETAIL);
      }

      return c.json({
        comments: comments.map(toCommentResponse),
      } satisfies v.InferOutput<typeof adminAlertCommentListSchema>);
    },
  )
  .post(
    "/alerts/:alertId/comments",
    ...adminOperation({
      operationId: "adminAddAlertComment",
      tags: [ADMIN_API_TAGS.alerts],
      summary: "Add a comment to a staff alert",
      description:
        "Adds a comment to one alert, as the user of the credential, and returns it. The JSON body " +
        "is `{\"body\": \"...\"}`. " + MENTION_RULES + " The other admins who commented on the " +
        "alert before also get a notification, but never the author. An alert can have at most " +
        `${ADMIN_ALERT_COMMENTS_PER_ALERT_MAX} comments: the operation then returns \`CONFLICT\`. ` +
        "Returns `NOT_FOUND` for an unknown `alertId`. A retry adds a second comment.",
      scope: "admin:alerts:write",
      responses: {
        200: jsonResponse({ description: "The new comment.", schema: adminAlertCommentSchema }),
        ...conflictResponse("The alert has the most comments that it can have."),
      },
    }),
    apiValidator("param", adminAlertIdParamSchema),
    apiValidator("json", adminAlertCommentBodySchema),
    async (c) => {
      const comment = await addAdminAlertComment({
        alertId: c.req.valid("param").alertId,
        authorId: requirePrincipal().userId,
        body: c.req.valid("json").body,
      });

      return c.json(toCommentResponse(comment) satisfies v.InferOutput<typeof adminAlertCommentSchema>);
    },
  )
  .patch(
    "/alerts/:alertId/comments/:commentId",
    ...adminOperation({
      operationId: "adminEditAlertComment",
      tags: [ADMIN_API_TAGS.alerts],
      summary: "Edit your own comment on a staff alert",
      description:
        "Replaces the `body` of one comment and sets `editedAt`. Only the author can edit a " +
        "comment: a comment of another user returns `FORBIDDEN`. " + MENTION_RULES + " Only the " +
        "admins that the edit adds as mentions get a notification. A mention that the comment " +
        "already had stays allowed, also when that user is no longer an admin. A body with no " +
        "change writes nothing. Returns `NOT_FOUND` when the comment is not on that alert.",
      scope: "admin:alerts:write",
      responses: {
        200: jsonResponse({ description: "The edited comment.", schema: adminAlertCommentSchema }),
      },
    }),
    apiValidator("param", adminAlertCommentParamSchema),
    apiValidator("json", adminAlertCommentBodySchema),
    async (c) => {
      const comment = await editAdminAlertComment({
        ...c.req.valid("param"),
        authorId: requirePrincipal().userId,
        body: c.req.valid("json").body,
      });

      return c.json(toCommentResponse(comment) satisfies v.InferOutput<typeof adminAlertCommentSchema>);
    },
  )
  .delete(
    "/alerts/:alertId/comments/:commentId",
    ...adminOperation({
      operationId: "adminDeleteAlertComment",
      tags: [ADMIN_API_TAGS.alerts],
      summary: "Delete your own comment on a staff alert",
      description:
        "Deletes one comment for good. Only the author can delete a comment: a comment of " +
        "another user returns `FORBIDDEN`. Returns `NOT_FOUND` when the comment is not on that " +
        "alert, also on a second delete of the same comment.",
      scope: "admin:alerts:write",
      responses: {
        200: jsonResponse({ description: "The comment is deleted.", schema: adminDeletedAlertCommentSchema }),
      },
    }),
    apiValidator("param", adminAlertCommentParamSchema),
    async (c) => {
      const { alertId, commentId } = c.req.valid("param");

      await deleteAdminAlertComment({ alertId, commentId, authorId: requirePrincipal().userId });

      return c.json({ id: commentId, deleted: true } satisfies v.InferOutput<typeof adminDeletedAlertCommentSchema>);
    },
  );
