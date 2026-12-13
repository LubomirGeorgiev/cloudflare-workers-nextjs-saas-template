import { ROLES_ENUM } from "@/app/enums";
import {
  BAN_REASON_MAX_LENGTH,
  DEFAULT_ADMIN_TABLE_PAGE_SIZE,
  EMAIL_MAX_LENGTH,
  MAX_ADMIN_TABLE_PAGE_SIZE,
} from "@/constants";
import { EDGE_HTML_ZONE_PURGE_OUTCOME } from "@/constants/edge-html-cache";
import { collectionSchema } from "@/../cms.config";
import { ADMIN_ALERT_SEVERITIES, ADMIN_ALERT_SUBJECT_TYPES } from "@/lib/admin-alerts/alert-kinds";
import {
  ADMIN_ALERT_LIST_DEFAULT_LIMIT,
  ADMIN_ALERT_LIST_MAX_LIMIT,
} from "@/lib/admin-alerts/alert-rules";
import { maxString, minMaxString, v } from "@/lib/validation";
import {
  booleanQueryField,
  integerQueryField,
  isoDateSchema,
  nullableIsoDateSchema,
} from "@/schemas/api/common.schema";
import { adminAlertListFilterFields, markAdminAlertReadSchema } from "@/schemas/admin-alerts.schema";
import { adminAlertCommentBodyField, deleteAdminAlertCommentSchema } from "@/schemas/admin-alert-comments.schema";
import { setTeamNameSchema } from "@/schemas/admin-teams.schema";
import {
  banDecisionFields,
  removeUserFromTeamSchema,
  revokeUserApiKeySchema,
  revokeUserConnectedAppSchema,
} from "@/schemas/admin-users.schema";
import { createBlockedEmailFields } from "@/schemas/admin-blocked-emails.schema";
import { idField } from "@/schemas/fields";
import { teamLimitOverridesSchema } from "@/schemas/limit-overrides.schema";
import { teamPlanLimitsSchema } from "@/constants/plans";
import { BLOCKED_EMAIL_KINDS } from "@/utils/email-pattern";

// Request and response shapes for the internal admin API. Handlers type mappers as
// `v.InferOutput<typeof schema>`, and nothing is translated. Only the internal document uses them.

const USER_ROLES = Object.values(ROLES_ENUM);

// A page cursor pair shared by the internal listings, bounded by the same admin-table ceilings the
// panel uses so a machine caller cannot ask for a larger page than a person can.
const pageField = integerQueryField({ min: 1, fallback: 1 });
const pageSizeField = integerQueryField({
  min: 1,
  max: MAX_ADMIN_TABLE_PAGE_SIZE,
  fallback: DEFAULT_ADMIN_TABLE_PAGE_SIZE,
});

export const adminListUsersQuerySchema = v.object({
  page: pageField,
  pageSize: pageSizeField,
  emailFilter: v.optional(maxString(EMAIL_MAX_LENGTH)),
  bannedOnly: v.optional(booleanQueryField()),
});

export const adminUserIdParamSchema = v.object({
  userId: idField("User ID is required"),
});

export const adminSetUserRoleSchema = v.object({
  role: v.picklist(USER_ROLES),
});

export const adminUserSchema = v.object({
  id: v.string(),
  email: v.nullable(v.string()),
  name: v.nullable(v.string()),
  role: v.picklist(USER_ROLES),
  // Email verification only. `bannedAt` is the separate, additive field: widening the meaning of
  // `status` would break every already-configured client that reads it.
  status: v.picklist(["active", "inactive"]),
  createdAt: isoDateSchema,
  lastActiveAt: nullableIsoDateSchema,
  bannedAt: nullableIsoDateSchema,
});

export const adminUserListSchema = v.object({
  users: v.array(adminUserSchema),
  totalCount: v.number(),
  page: v.number(),
  pageSize: v.number(),
  totalPages: v.number(),
});

export const adminListOAuthAppsQuerySchema = v.object({
  page: pageField,
  pageSize: pageSizeField,
});

export const adminOAuthAppClientIdParamSchema = v.object({
  clientId: idField("Client ID is required"),
});

export const adminSetOAuthAppVerifiedSchema = v.object({
  isVerified: v.boolean(),
});

export const adminOAuthAppSchema = v.object({
  clientId: v.string(),
  name: v.nullable(v.string()),
  isVerified: v.boolean(),
  registrationSource: v.nullable(v.string()),
  redirectUris: v.array(v.string()),
  verifiedAt: nullableIsoDateSchema,
  createdAt: isoDateSchema,
});

export const adminOAuthAppListSchema = v.object({
  apps: v.array(adminOAuthAppSchema),
  totalCount: v.number(),
  page: v.number(),
  pageSize: v.number(),
  totalPages: v.number(),
});

// ---------------------------------------------------------------------------
// Suspension and the registration blocklist. The bodies spread `banDecisionFields`, the same fields
// as the admin form and the server actions, so the notice default is defined once.
// ---------------------------------------------------------------------------

export const adminBanUserBodySchema = v.object(banDecisionFields);
export const adminUnbanUserBodySchema = v.object(banDecisionFields);

// Declared once: ban and unban report the same set, so a new outcome cannot reach one door only.
// `queue-failed` means the notice was asked for and the queue write rejected — nothing was sent.
const noticeOutcomeField = v.picklist([
  "queued",
  "queue-failed",
  "not-requested",
  "no-email-address",
]);

export const adminBanResultSchema = v.object({
  userId: v.string(),
  bannedAt: isoDateSchema,
  alreadyBanned: v.boolean(),
  revokedApiKeyCount: v.number(),
  revokedGrantCount: v.number(),
  revokedInvitationCount: v.number(),
  cancelledSubscriptionCount: v.number(),
  // Subscriptions neither Stripe nor the retry queue took. Nothing will cancel them by itself.
  subscriptionCancellationFailedCount: v.number(),
  noticeOutcome: noticeOutcomeField,
});

export const adminUnbanResultSchema = v.object({
  userId: v.string(),
  wasNotBanned: v.boolean(),
  cancelledSubscriptionCount: v.number(),
  noticeOutcome: noticeOutcomeField,
});

const adminBanEventSchema = v.object({
  id: v.string(),
  action: v.picklist(["ban", "unban"]),
  internalReason: v.string(),
  externalReason: v.nullable(v.string()),
  actorUserId: v.nullable(v.string()),
  actorName: v.nullable(v.string()),
  noticeQueuedAt: nullableIsoDateSchema,
  cancelledSubscriptionCount: v.nullable(v.number()),
  createdAt: isoDateSchema,
});

export const adminBanEventListSchema = v.object({
  events: v.array(adminBanEventSchema),
});

export const adminListBlockedEmailsQuerySchema = v.object({
  page: pageField,
  pageSize: pageSizeField,
});

export const adminBlockedEmailIdParamSchema = v.object({
  id: idField("Blocked email ID is required"),
});

export const adminCreateBlockedEmailSchema = v.object(createBlockedEmailFields);

export const adminBlockedEmailSchema = v.object({
  id: v.string(),
  kind: v.picklist(Object.values(BLOCKED_EMAIL_KINDS)),
  value: v.string(),
  pattern: v.string(),
  reason: v.nullable(v.string()),
  createdByUserId: v.nullable(v.string()),
  createdAt: isoDateSchema,
});

export const adminBlockedEmailListSchema = v.object({
  entries: v.array(adminBlockedEmailSchema),
  totalCount: v.number(),
  page: v.number(),
  pageSize: v.number(),
  totalPages: v.number(),
});

// ---------------------------------------------------------------------------
// System maintenance. Only the two collection routes document a body, because a documented body is
// required. `collection` is optional, so send `{}` for every collection.
// ---------------------------------------------------------------------------

export const adminSystemCollectionBodySchema = v.object({
  collection: v.optional(collectionSchema),
});

// The panel puts both purges behind a destructive dialog. A machine caller has no dialog, so it
// states the same intent in the body: without `confirm: true` the request is a rejected field.
export const adminSystemPurgeConfirmBodySchema = v.object({
  confirm: v.literal(true),
});

export const adminSystemActionResultSchema = v.object({
  message: v.string(),
});

// Shared by the two purges that report how much they deleted: the KV page cache and the stored
// edge HTML pages.
export const adminPurgeCountResultSchema = v.object({
  message: v.string(),
  deletedKeyCount: v.number(),
});

// The edge HTML purge also reports its zone-wide half, so a caller can tell a partial purge apart.
export const adminEdgeHtmlPurgeResultSchema = v.object({
  ...adminPurgeCountResultSchema.entries,
  zonePurge: v.picklist(Object.values(EDGE_HTML_ZONE_PURGE_OUTCOME)),
});

export const adminTeamIdParamSchema = v.object({
  teamId: idField("Team ID is required"),
});

export const adminCancelTeamSubscriptionSchema = v.object({
  reason: minMaxString({ min: 1, max: BAN_REASON_MAX_LENGTH }),
});

export const adminCancelTeamSubscriptionResultSchema = v.object({
  cancelled: v.boolean(),
});

// The staff limit overrides of one team. The limits use the units of `plans.json`.
export const adminTeamLimitsSchema = v.object({
  planId: v.string(),
  // False: a paid plan with no paid access. `planLimits` are the Free limits, and only
  // `appliedOverrides` apply.
  isActive: v.boolean(),
  // The plan with its add-ons, before the overrides.
  planLimits: teamPlanLimitsSchema,
  // Only the keys that staff set, as stored.
  overrides: teamLimitOverridesSchema,
  // The stored keys in effect now. With `isActive` false: only the keys below the Free values.
  appliedOverrides: teamLimitOverridesSchema,
  // True: nothing customer-facing says that the limits are custom. The limits apply either way.
  hideFromCustomer: v.boolean(),
  // What the team gets: `planLimits`, with each applied override in place of the plan value.
  limits: teamPlanLimitsSchema,
});

export const adminSetTeamLimitOverridesBodySchema = v.object({
  // The full new set. A key that is absent goes back to the plan value; `{}` removes every override.
  overrides: teamLimitOverridesSchema,
  // Absent means false: the customer sees the "Custom limits" card. Ignored when `overrides` is `{}`.
  hideFromCustomer: v.optional(v.boolean(), false),
  // Written to the audit log line with the change.
  reason: minMaxString({ min: 1, max: BAN_REASON_MAX_LENGTH }),
});

// ---------------------------------------------------------------------------
// Admin alerts. The filters are `adminAlertListFilterFields`. Only `limit` is here: a query
// string carries a number as text.
// ---------------------------------------------------------------------------

export const adminListAlertsQuerySchema = v.object({
  ...adminAlertListFilterFields,
  limit: integerQueryField({
    min: 1,
    max: ADMIN_ALERT_LIST_MAX_LIMIT,
    fallback: ADMIN_ALERT_LIST_DEFAULT_LIMIT,
  }),
});

export const adminAlertIdParamSchema = v.object({
  alertId: markAdminAlertReadSchema.entries.alertId,
});

export const adminAlertCommentParamSchema = deleteAdminAlertCommentSchema;

export const adminMarkAlertReadBodySchema = v.strictObject({
  count: v.pipe(
    markAdminAlertReadSchema.entries.count,
    v.description("The `count` of the alert as you saw it in adminListAlerts."),
  ),
});

export const adminAlertSchema = v.object({
  id: v.string(),
  // A string, not a picklist: a stored row can keep a kind that the registry no longer has.
  kind: v.string(),
  severity: v.picklist(Object.values(ADMIN_ALERT_SEVERITIES)),
  title: v.string(),
  subjectType: v.picklist(Object.values(ADMIN_ALERT_SUBJECT_TYPES)),
  subjectId: v.nullable(v.string()),
  teamId: v.nullable(v.string()),
  count: v.number(),
  firstSeenAt: isoDateSchema,
  lastSeenAt: isoDateSchema,
  readAt: nullableIsoDateSchema,
  details: v.nullable(v.record(v.string(), v.union([v.number(), v.string()]))),
  adminUrl: v.string(),
  alertUrl: v.string(),
});

export const adminAlertListSchema = v.object({
  alerts: v.array(adminAlertSchema),
  nextCursor: v.nullable(v.string()),
});

export const adminAlertUnreadCountSchema = v.object({
  total: v.number(),
  errors: v.number(),
});

export const adminMarkAlertReadResultSchema = v.object({
  id: v.string(),
  alreadyRead: v.boolean(),
});

export const adminMarkAllAlertsReadResultSchema = v.object({
  markedCount: v.number(),
});

export const adminAlertCommentBodySchema = v.strictObject({
  body: v.pipe(
    adminAlertCommentBodyField,
    v.description("The comment text. Mention an admin with the token `@[<userId>]`, such as `@[usr_abc123]`."),
  ),
});

const adminAlertCommentPersonSchema = v.object({
  userId: v.string(),
  name: v.string(),
});

export const adminAlertCommentSchema = v.object({
  id: v.string(),
  alertId: v.string(),
  author: adminAlertCommentPersonSchema,
  body: v.string(),
  // The live admins among the mention tokens. A token of another user is not in the list.
  mentions: v.array(adminAlertCommentPersonSchema),
  createdAt: isoDateSchema,
  editedAt: nullableIsoDateSchema,
});

export const adminAlertCommentListSchema = v.object({
  comments: v.array(adminAlertCommentSchema),
});

export const adminDeletedAlertCommentSchema = v.object({
  id: v.string(),
  deleted: v.literal(true),
});

// The panel's own field rules, so a name or id the panel refuses is refused here too.
export const adminRenameTeamBodySchema = v.omit(setTeamNameSchema, ["teamId"]);

export const adminRenamedTeamSchema = v.object({
  id: v.string(),
  name: v.string(),
  slug: v.string(),
});

export const adminTeamMemberParamSchema = removeUserFromTeamSchema;

export const adminUserApiKeyParamSchema = revokeUserApiKeySchema;

export const adminUserConnectedAppParamSchema = revokeUserConnectedAppSchema;

export const adminUserCredentialsSchema = v.object({
  apiKeys: v.array(v.object({
    id: v.string(),
    name: v.string(),
    keyPrefix: v.string(),
    last4: v.string(),
    scopes: v.array(v.string()),
    teamId: v.nullable(v.string()),
    teamName: v.nullable(v.string()),
    createdAt: isoDateSchema,
    lastUsedAt: nullableIsoDateSchema,
    expiresAt: nullableIsoDateSchema,
  })),
  connectedApps: v.array(v.object({
    grantId: v.string(),
    clientId: v.string(),
    name: v.nullable(v.string()),
    isVerified: v.boolean(),
    scopes: v.array(v.string()),
    grantedAt: nullableIsoDateSchema,
  })),
  teams: v.array(v.object({
    teamId: v.string(),
    teamName: v.string(),
    teamSlug: v.string(),
    roleId: v.string(),
    roleName: v.nullable(v.string()),
    isSystemRole: v.boolean(),
    isActive: v.boolean(),
    joinedAt: nullableIsoDateSchema,
  })),
});

export const adminRevokedApiKeySchema = v.object({
  success: v.literal(true),
  teamId: v.nullable(v.string()),
});
