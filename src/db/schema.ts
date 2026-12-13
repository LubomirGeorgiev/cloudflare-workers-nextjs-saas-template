import { sqliteTable, integer, text, index, uniqueIndex } from "drizzle-orm/sqlite-core";
import { defineRelations, type InferSelectModel, sql } from "drizzle-orm";

import type Stripe from "stripe";
import { CMS_ENTRY_STATUS, ROLES_ENUM, type UserRole } from "@/app/enums";
import { DEFAULT_LOCALE, type Locale } from "@/i18n/config";
import type { BillingInterval, TeamPlanId } from "@/constants/plans";
import type { TeamAddonQuantities } from "@/constants/addons";
import type { JSONContent } from "@tiptap/core"
import { cmsNavigationKeys, type CmsNavigationKey } from "@/../cms.config";
import { cmsEntryStatusTuple, type CmsEntryStatus, type SourceContentHashes } from "@/types/cms";
import {
  cmsNavigationNodeTypeTuple,
  type CmsIconBody,
  type CmsNavigationNodeType,
} from "@/types/cms-navigation";
import type { ScheduledJobPayload, ScheduledJobType } from "@/lib/scheduler/jobs";
import type { CollectionsUnion } from "../../cms.config";
import { createRandomId } from "@/utils/random-token";
import type { BlockedEmailKind } from "@/utils/email-pattern";
import {
  BAN_REASON_MAX_LENGTH,
  BLOCKED_EMAIL_REASON_MAX_LENGTH,
  HEARTBEAT_NAME_MAX_LENGTH,
  PUSH_AUTH_MAX_LENGTH,
  ADMIN_ALERT_COMMENT_BODY_MAX_LENGTH,
  PUSH_DEVICE_NAME_MAX_LENGTH,
  PUSH_ENDPOINT_MAX_LENGTH,
  PUSH_P256DH_MAX_LENGTH,
} from "@/constants";
import type { PushChannel, PushSeverityLevel } from "@/lib/push/push-rules";
import type { HeartbeatPingStatus } from "@/lib/heartbeats/heartbeat-rules";
import type {
  AdminAlertDetails,
  AdminAlertKind,
  AdminAlertSeverity,
  AdminAlertSubjectType,
} from "@/lib/admin-alerts/alert-kinds";

const roleTuple = Object.values(ROLES_ENUM) as [string, ...string[]];

const commonColumns = {
  createdAt: integer({
    mode: "timestamp",
  }).$defaultFn(() => new Date()).notNull(),
  updatedAt: integer({
    mode: "timestamp",
  }).$onUpdateFn(() => new Date()).notNull(),
  updateCounter: integer().default(0).$onUpdate(() => sql`updateCounter + 1`),
}

export const userTable = sqliteTable("user", {
  ...commonColumns,
  id: text().primaryKey().$defaultFn(() => `usr_${createRandomId()}`).notNull(),
  firstName: text({
    length: 255,
  }),
  lastName: text({
    length: 255,
  }),
  email: text({
    length: 255,
  }),
  passwordHash: text(),
  role: text({
    enum: roleTuple,
  }).$type<UserRole>().default(ROLES_ENUM.USER).notNull(),
  emailVerified: integer({
    mode: "timestamp",
  }),
  signUpIpAddress: text({
    length: 100,
  }),
  googleAccountId: text({
    length: 255,
  }),
  /**
   * This can either be an absolute or relative path to an image
   */
  avatar: text({
    length: 600,
  }),
  // User's explicit UI language (BCP-47 short code, e.g. "en"/"es"). Null = not set;
  // negotiate from cookie/Accept-Language instead. Validated against LOCALES in app code.
  preferredLocale: text({ length: 10 }).$type<Locale>(),
  // Set when this user starts a free trial on any team, so trials can't be farmed by
  // creating fresh teams. Checked together with team.trialUsedAt for eligibility.
  trialUsedAt: integer({ mode: "timestamp" }),
  // Usage hint, not an audit trail: stamped from getCurrentSession at most every
  // USER_ACTIVITY_UPDATE_INTERVAL (see src/utils/user-activity.ts). Null = never seen.
  lastActiveAt: integer({ mode: "timestamp" }),
  // Set when staff ban this account. Null = not banned. The one authoritative ban fact; every
  // KV snapshot mirrors it, and `user_ban_event` records how it got that way. A column rather
  // than a join because every enforcement point reads it off a row it already loads.
  bannedAt: integer({ mode: "timestamp" }),
}, (table) => ([
  index('google_account_id_idx').on(table.googleAccountId),
  index('role_idx').on(table.role),
  index('user_created_at_idx').on(table.createdAt),
  index('user_banned_at_idx').on(table.bannedAt),
  uniqueIndex('user_email_unique').on(table.email),
]));

export type UserBanEventAction = "ban" | "unban";

// The history of every ban and unban, one row per action. `user.bannedAt` holds the state. Rows are
// not updated after the write and not deleted, so a ban → unban → ban cycle keeps every round.
export const userBanEventTable = sqliteTable("user_ban_event", {
  ...commonColumns,
  // Runtime default instead of commonColumns' SQL DEFAULT: new tables must not introduce
  // database-level defaults (see CLAUDE.md D1 schema-change safety).
  updateCounter: integer().$defaultFn(() => 0).$onUpdate(() => sql`updateCounter + 1`),
  id: text().primaryKey().$defaultFn(() => `bevt_${createRandomId()}`).notNull(),
  userId: text().notNull().references(() => userTable.id),
  // "ban" | "unban". Plain text, not an enum: a SQLite CHECK constraint would force a table
  // rebuild to extend the set later.
  action: text({ length: 20 }).$type<UserBanEventAction>().notNull(),
  // Staff-only. Required for both actions. No code path copies this into an email payload.
  internalReason: text({ length: BAN_REASON_MAX_LENGTH }).notNull(),
  // What the user is told, verbatim. Null = the notice carried no reason, either because staff
  // wrote none or because no notice was sent at all.
  externalReason: text({ length: BAN_REASON_MAX_LENGTH }),
  // The admin who acted. Plain text rather than a second FK to `user`: an actor who is later
  // deleted must not be able to block the write, and this is a record, not a relation.
  actorUserId: text({ length: 255 }),
  // Null = no notice was sent, either because staff chose silence or because the account had
  // no email address. Set when the notice was queued.
  noticeQueuedAt: integer({ mode: "timestamp" }),
  // Ban events only: how many owned-team subscriptions this ban cancelled. The unban notice
  // reads it from the most recent ban event.
  cancelledSubscriptionCount: integer(),
}, (table) => ([
  // The only access pattern: one user's events, newest first.
  index("user_ban_event_user_created_at_idx").on(table.userId, table.createdAt),
]));

// Email patterns that may not create an account. Governs registration only: an existing account
// is stopped by a ban, never by a row here. `value` is the parsed form the matcher compares
// against (see src/utils/email-pattern.ts), so every lookup is an indexed equality.
export const bannedEmailTable = sqliteTable("banned_email", {
  ...commonColumns,
  // Runtime default instead of commonColumns' SQL DEFAULT: new tables must not introduce
  // database-level defaults (see CLAUDE.md D1 schema-change safety).
  updateCounter: integer().$defaultFn(() => 0).$onUpdate(() => sql`updateCounter + 1`),
  id: text().primaryKey().$defaultFn(() => `bmail_${createRandomId()}`).notNull(),
  // "email" | "domain" | "domain-suffix". Plain text, not an enum: a SQLite CHECK constraint
  // would force a table rebuild to extend the set later.
  kind: text({ length: 20 }).$type<BlockedEmailKind>().notNull(),
  // The normalized value the matcher compares against: a full address for "email", a bare
  // domain for the two domain kinds. Never the raw `*@` pattern.
  value: text({ length: 255 }).notNull(),
  // What the admin typed, kept for the UI so the list reads back as it was entered.
  pattern: text({ length: 255 }).notNull(),
  reason: text({ length: BLOCKED_EMAIL_REASON_MAX_LENGTH }),
  createdByUserId: text({ length: 255 }),
}, (table) => ([
  uniqueIndex('banned_email_kind_value_unique').on(table.kind, table.value),
  index('banned_email_created_at_idx').on(table.createdAt),
]));

// Actionable errors and warnings that staff read in the admin panel. Not a log store: one row per
// `dedupeKey`, and a repeat adds to `count` and reopens the row (src/lib/admin-alerts/).
export const adminAlertTable = sqliteTable("admin_alert", {
  ...commonColumns,
  // Runtime default instead of commonColumns' SQL DEFAULT: new tables must not introduce
  // database-level defaults (see CLAUDE.md D1 schema-change safety).
  updateCounter: integer().$defaultFn(() => 0).$onUpdate(() => sql`updateCounter + 1`),
  id: text().primaryKey().$defaultFn(() => `aal_${createRandomId()}`).notNull(),
  // Plain text, not an enum: a SQLite CHECK constraint would force a table rebuild to extend the set.
  kind: text({ length: 100 }).$type<AdminAlertKind>().notNull(),
  severity: text({ length: 20 }).$type<AdminAlertSeverity>().notNull(),
  dedupeKey: text({ length: 600 }).notNull(),
  subjectType: text({ length: 50 }).$type<AdminAlertSubjectType>().notNull(),
  subjectId: text({ length: 255 }),
  teamId: text({ length: 255 }),
  count: integer().notNull(),
  firstSeenAt: integer({ mode: "timestamp" }).notNull(),
  lastSeenAt: integer({ mode: "timestamp" }).notNull(),
  readAt: integer({ mode: "timestamp" }),
  // Plain text rather than an FK: a deleted admin must not block the write.
  readByUserId: text({ length: 255 }),
  // Numbers and short codes only, never user content or error text.
  details: text({ mode: "json" }).$type<AdminAlertDetails>(),
  // Null = this occurrence still needs a Web Push. A repeat that reopens a read alert sets it back
  // to null (src/lib/admin-alerts/record-admin-alert.ts).
  pushedAt: integer({ mode: "timestamp" }),
}, (table) => ([
  uniqueIndex("admin_alert_dedupe_key_unique").on(table.dedupeKey),
  // The list order: unread first, then newest `lastSeenAt`. The retention sweep uses them too.
  index("admin_alert_read_at_last_seen_at_idx").on(table.readAt, table.lastSeenAt),
  index("admin_alert_severity_read_at_last_seen_at_idx").on(table.severity, table.readAt, table.lastSeenAt),
  index("admin_alert_team_id_idx").on(table.teamId),
]));

// One comment of one admin on one alert (src/lib/admin-alerts/alert-comments.ts). A mention is a
// token of a user id in `body` (src/lib/admin-alerts/alert-mentions.ts).
export const adminAlertCommentTable = sqliteTable("admin_alert_comment", {
  ...commonColumns,
  // Runtime default instead of commonColumns' SQL DEFAULT: new tables must not introduce
  // database-level defaults (see CLAUDE.md D1 schema-change safety).
  updateCounter: integer().$defaultFn(() => 0).$onUpdate(() => sql`updateCounter + 1`),
  id: text().primaryKey().$defaultFn(() => `aac_${createRandomId()}`).notNull(),
  // Plain text, not an FK: the alert purge deletes the comments in the same D1 batch as the alert.
  alertId: text({ length: 255 }).notNull(),
  // The author.
  userId: text().notNull().references(() => userTable.id),
  body: text({ length: ADMIN_ALERT_COMMENT_BODY_MAX_LENGTH }).notNull(),
  // The user ids of the mention tokens in `body`, without repeats.
  mentionedUserIds: text({ mode: "json" }).$type<string[]>().notNull(),
  // Null = the author did not edit the comment.
  editedAt: integer({ mode: "timestamp" }),
}, (table) => ([
  index("admin_alert_comment_alert_id_created_at_idx").on(table.alertId, table.createdAt),
]));

// One Web Push subscription: one browser on one device. `channel` says which service worker made
// it, so a feature reads and deletes only its own devices. A feature keeps its settings elsewhere.
export const pushSubscriptionTable = sqliteTable("push_subscription", {
  ...commonColumns,
  // Runtime default instead of commonColumns' SQL DEFAULT: new tables must not introduce
  // database-level defaults (see CLAUDE.md D1 schema-change safety).
  updateCounter: integer().$defaultFn(() => 0).$onUpdate(() => sql`updateCounter + 1`),
  id: text().primaryKey().$defaultFn(() => `psub_${createRandomId()}`).notNull(),
  userId: text().notNull().references(() => userTable.id),
  // Plain text, not an enum: a SQLite CHECK constraint would force a table rebuild to extend the set.
  channel: text({ length: 20 }).$type<PushChannel>().notNull(),
  endpoint: text({ length: PUSH_ENDPOINT_MAX_LENGTH }).notNull(),
  p256dh: text({ length: PUSH_P256DH_MAX_LENGTH }).notNull(),
  auth: text({ length: PUSH_AUTH_MAX_LENGTH }).notNull(),
  deviceName: text({ length: PUSH_DEVICE_NAME_MAX_LENGTH }).notNull(),
  lastSuccessAt: integer({ mode: "timestamp" }),
  lastFailureAt: integer({ mode: "timestamp" }),
  consecutiveFailures: integer().notNull(),
}, (table) => ([
  uniqueIndex("push_subscription_endpoint_unique").on(table.endpoint),
  index("push_subscription_user_id_channel_idx").on(table.userId, table.channel),
]));

// The admin alert settings of one `admin` push device. They filter which alerts it gets
// (`shouldPushToDevice` in src/lib/push/push-rules.ts).
export const adminPushDeviceSettingTable = sqliteTable("admin_push_device_setting", {
  ...commonColumns,
  // Runtime default instead of commonColumns' SQL DEFAULT: new tables must not introduce
  // database-level defaults (see CLAUDE.md D1 schema-change safety).
  updateCounter: integer().$defaultFn(() => 0).$onUpdate(() => sql`updateCounter + 1`),
  id: text().primaryKey().$defaultFn(() => `apds_${createRandomId()}`).notNull(),
  pushSubscriptionId: text().notNull().references(() => pushSubscriptionTable.id, { onDelete: "cascade" }),
  // The owner when the settings were made. A device that moves to another admin starts again.
  userId: text().notNull().references(() => userTable.id),
  // Plain text, not an enum: a SQLite CHECK constraint would force a table rebuild to extend the set.
  severityLevel: text({ length: 20 }).$type<PushSeverityLevel>().notNull(),
  internalEnabled: integer({ mode: "boolean" }).notNull(),
  externalEnabled: integer({ mode: "boolean" }).notNull(),
  // The disabled kinds, not the enabled ones, so a new kind is on by default.
  disabledKinds: text({ mode: "json" }).$type<string[]>().notNull(),
  // Null = on. The comments and mentions of other admins (`shouldPushCommentToDevice`).
  commentsEnabled: integer({ mode: "boolean" }),
}, (table) => ([
  uniqueIndex("admin_push_device_setting_push_subscription_id_unique").on(table.pushSubscriptionId),
]));

// The notification choices of one admin that are not per device. No row = email off.
export const adminNotificationPreferenceTable = sqliteTable("admin_notification_preference", {
  ...commonColumns,
  // Runtime default instead of commonColumns' SQL DEFAULT: new tables must not introduce
  // database-level defaults (see CLAUDE.md D1 schema-change safety).
  updateCounter: integer().$defaultFn(() => 0).$onUpdate(() => sql`updateCounter + 1`),
  id: text().primaryKey().$defaultFn(() => `anp_${createRandomId()}`).notNull(),
  userId: text().notNull().references(() => userTable.id),
  // An email for each pushed error alert.
  emailErrorsEnabled: integer({ mode: "boolean" }).notNull(),
  // Null = off. An email for each comment that mentions this admin or follows their comment.
  emailCommentsEnabled: integer({ mode: "boolean" }),
}, (table) => ([
  uniqueIndex("admin_notification_preference_user_id_unique").on(table.userId),
]));

// Also called by the guarded INSERT ... SELECT in `createHeartbeatCheck`, which skips schema defaults.
export function createHeartbeatCheckId(): string {
  return `hbc_${createRandomId()}`;
}

// A job that must ping in time. The cron records `heartbeat_missed` when it does not
// (src/lib/heartbeats/heartbeat-rules.ts).
export const heartbeatCheckTable = sqliteTable("heartbeat_check", {
  ...commonColumns,
  // Runtime default instead of commonColumns' SQL DEFAULT: new tables must not introduce
  // database-level defaults (see CLAUDE.md D1 schema-change safety).
  updateCounter: integer().$defaultFn(() => 0).$onUpdate(() => sql`updateCounter + 1`),
  id: text().primaryKey().$defaultFn(createHeartbeatCheckId).notNull(),
  // The slug in the ping URL.
  name: text({ length: HEARTBEAT_NAME_MAX_LENGTH }).notNull(),
  intervalSeconds: integer().notNull(),
  graceSeconds: integer().notNull(),
  // The one ingest key that may ping. Plain text, not an FK: a deleted key must not block a write.
  // A check whose key is gone cannot be pinged.
  apiKeyId: text({ length: 255 }).notNull(),
  lastPingAt: integer({ mode: "timestamp" }),
  lastStatus: text({ length: 20 }).$type<HeartbeatPingStatus>(),
  lastExitCode: integer(),
  // Null = not in the missed state.
  missedAt: integer({ mode: "timestamp" }),
  // Null = not in the failed state. The start of the incident that a later `ok` ping recovers.
  failedAt: integer({ mode: "timestamp" }),
  // Null = active.
  pausedAt: integer({ mode: "timestamp" }),
  // The last resume. The clock restarts here, so a resumed check is not missed at once.
  resumedAt: integer({ mode: "timestamp" }),
}, (table) => ([
  uniqueIndex("heartbeat_check_name_unique").on(table.name),
]));

export const passKeyCredentialTable = sqliteTable("passkey_credential", {
  ...commonColumns,
  id: text().primaryKey().$defaultFn(() => `pkey_${createRandomId()}`).notNull(),
  userId: text().notNull().references(() => userTable.id),
  credentialId: text({
    length: 255,
  }).notNull(),
  credentialPublicKey: text({
    length: 255,
  }).notNull(),
  counter: integer().notNull(),
  // Optional array of AuthenticatorTransport as JSON string
  transports: text({
    length: 255,
  }),
  // Authenticator Attestation GUID. We use this to identify the device/authenticator app that created the passkey
  aaguid: text({
    length: 255,
  }),
  // The user agent of the device that created the passkey
  userAgent: text({
    length: 255,
  }),
  // The IP address that created the passkey
  ipAddress: text({
    length: 100,
  }),
}, (table) => ([
  index('user_id_idx').on(table.userId),
  uniqueIndex('passkey_credential_credentialId_unique').on(table.credentialId),
]));

// Team table
export const teamTable = sqliteTable("team", {
  ...commonColumns,
  id: text().primaryKey().$defaultFn(() => `team_${createRandomId()}`).notNull(),
  name: text({ length: 255 }).notNull(),
  slug: text({ length: 255 }).notNull(),
  description: text({ length: 1000 }),
  avatarUrl: text({ length: 600 }),
  settings: text({ length: 10000 }),
  // Stripe customer email; falls back to the acting user's email in ensureStripeCustomer.
  billingEmail: text({ length: 255 }),
    // Our TeamPlanId. A new column (not a rename of `planId`), because ADD COLUMN with a DEFAULT is
    // valid in SQLite and a default change on an existing column forces a table rebuild.
    // getPlan() and entitlements still treat null as "free".
  subscriptionPlanId: text({ length: 100 }).$type<TeamPlanId>().default("free"),
  // Subscription current period end (item-level current_period_end from Stripe).
  planExpiresAt: integer({ mode: "timestamp" }),
  stripeCustomerId: text({ length: 255 }),
  // Doubles as the team's single checkout slot: createSubscriptionAction claims it
  // atomically (WHERE NULL) so concurrent subscribes converge on one subscription.
  stripeSubscriptionId: text({ length: 255 }),
  // Stripe subscription status (active, trialing, past_due, canceled, incomplete,
  // incomplete_expired, unpaid, paused) or null.
  subscriptionStatus: text({ length: 50 }).$type<Stripe.Subscription.Status>(),
  // Billing interval of the current subscription ("month" | "year"), mirrored from the
  // Stripe price so the billing UI can tell yearly from monthly without a Stripe call.
  subscriptionInterval: text({ length: 10 }).$type<BillingInterval>(),
  // JSON object mapping TeamAddonId -> quantity (src/constants/addons.ts) mirrored from
  // the subscription's add-on items by reconcileTeamFromSubscription; null when none.
  subscriptionAddonIds: text({ mode: "json" }).$type<TeamAddonQuantities>(),
  // Mirrors Stripe's cancel_at_period_end (0/1) so billing reads stay DB-only.
  cancelAtPeriodEnd: integer().default(0).notNull(),
  // Set the first time a subscription reaches `trialing`; a team gets one free trial ever.
  trialUsedAt: integer({ mode: "timestamp" }),
  // Staff only. JSON of the limits that staff replaced, plus the hide flag; null = none. Plain
  // text, not `mode: "json"`: a bad value must not throw on the row read (src/utils/entitlements.ts).
  limitOverrides: text(),
}, (table) => ([
  uniqueIndex('team_slug_unique').on(table.slug),
  uniqueIndex('team_stripe_customer_id_unique').on(table.stripeCustomerId),
  uniqueIndex('team_stripe_subscription_id_unique').on(table.stripeSubscriptionId),
]));

// Team membership table
export const teamMembershipTable = sqliteTable("team_membership", {
  ...commonColumns,
  id: text().primaryKey().$defaultFn(() => `tmem_${createRandomId()}`).notNull(),
  teamId: text().notNull().references(() => teamTable.id),
  userId: text().notNull().references(() => userTable.id),
  roleId: text().notNull(),
  isSystemRole: integer().default(1).notNull(),
  invitedBy: text().references(() => userTable.id),
  invitedAt: integer({ mode: "timestamp" }),
  joinedAt: integer({ mode: "timestamp" }),
  expiresAt: integer({ mode: "timestamp" }),
  isActive: integer().default(1).notNull(),
}, (table) => ([
  index('team_membership_user_id_idx').on(table.userId),
    // One membership per (team, user), so concurrent joins cannot duplicate seats. On a legacy DB,
    // dedupe before this index applies (see "Preflight" in README.md). The new name forces a drop and
    // create, because the pinned drizzle-kit does not detect an index() to uniqueIndex() change.
  uniqueIndex('team_membership_team_user_unique').on(table.teamId, table.userId),
]));

// Team role table
// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle Kit discovers exported tables.
export const teamRoleTable = sqliteTable("team_role", {
  ...commonColumns,
  id: text().primaryKey().$defaultFn(() => `trole_${createRandomId()}`).notNull(),
  teamId: text().notNull().references(() => teamTable.id),
  name: text({ length: 255 }).notNull(),
  description: text({ length: 1000 }),
  permissions: text({ mode: 'json' }).notNull().$type<string[]>(),
  metadata: text({ length: 5000 }),
  isEditable: integer().default(1).notNull(),
}, (table) => ([
  // Independent unique index enforces one role name per team (not a schema-level .unique()).
  // Renamed from team_role_name_unique_idx: see team_membership_team_user_unique note.
  uniqueIndex('team_role_team_name_unique').on(table.teamId, table.name),
]));

// Team invitation table
export const teamInvitationTable = sqliteTable("team_invitation", {
  ...commonColumns,
  id: text().primaryKey().$defaultFn(() => `tinv_${createRandomId()}`).notNull(),
  teamId: text().notNull().references(() => teamTable.id),
  email: text({ length: 255 }).notNull(),
  roleId: text().notNull(),
  isSystemRole: integer().default(1).notNull(),
  token: text({ length: 255 }).notNull(),
  invitedBy: text().notNull().references(() => userTable.id),
  expiresAt: integer({ mode: "timestamp" }).notNull(),
  acceptedAt: integer({ mode: "timestamp" }),
  acceptedBy: text().references(() => userTable.id),
}, (table) => ([
  index('team_invitation_team_pending_idx').on(table.teamId, table.acceptedAt, table.expiresAt),
  index('team_invitation_email_pending_idx').on(table.email, table.acceptedAt, table.expiresAt),
    // One pending invitation per (team, email). `WHERE acceptedAt IS NULL` lets a removed member be
    // invited again. The app normalizes the email. The index has a new name so the pinned
    // drizzle-kit emits a clean drop and create.
  uniqueIndex('team_invitation_team_email_pending_unique')
    .on(table.teamId, table.email)
    .where(sql`${table.acceptedAt} IS NULL`),
  uniqueIndex('team_invitation_token_unique').on(table.token),
  // Ban revokes the pending invitations the banned user sent, so `invitedBy` is a lookup key.
  index('team_invitation_invited_by_idx').on(table.invitedBy),
]));

// Trial reservation table. Reserved atomically BEFORE Stripe subscription creation so the
// once-per-user / once-per-team free trial cannot be farmed across concurrent requests.
// Unique indexes on userId and teamId make the reservation the authoritative eligibility gate.
export const teamTrialReservationTable = sqliteTable("team_trial_reservation", {
  ...commonColumns,
  // Runtime default instead of commonColumns' SQL DEFAULT: new tables must not introduce
  // database-level defaults (see CLAUDE.md D1 schema-change safety).
  updateCounter: integer().$defaultFn(() => 0).$onUpdate(() => sql`updateCounter + 1`),
  id: text().primaryKey().$defaultFn(() => `ttrl_${createRandomId()}`).notNull(),
  userId: text().notNull().references(() => userTable.id),
  teamId: text().notNull().references(() => teamTable.id),
  // Stripe idempotency keys are only reusable with identical parameters. Persist the
  // immutable checkout inputs so an ambiguous attempt can resume, while a different
  // SetupIntent/plan/interval remains blocked by the same trial reservation.
  setupIntentId: text().notNull(),
  planId: text().notNull(),
  interval: text().notNull(),
  customerId: text().notNull(),
  paymentMethodId: text().notNull(),
  priceId: text().notNull(),
  trialDays: integer().notNull(),
  // Recovery bookkeeping (all nullable, no DB defaults per D1 rules). Set once Stripe
  // confirms the trial subscription, so a crashed attempt is settled by retrieving the
  // real subscription instead of blindly re-creating one.
  stripeSubscriptionId: text(),
  // A race-loser subscription that could not be confirmed canceled inline; the recovery
  // sweep cancels it later instead of leaving a silent orphan on Stripe.
  orphanedSubscriptionId: text(),
  // Last error marker and the time of the most recent recovery attempt, so the sweep can
  // throttle repeated Stripe calls against a still-ambiguous reservation.
  lastError: text(),
  lastRecoveryAt: integer({ mode: "timestamp" }),
}, (table) => ([
  uniqueIndex('team_trial_reservation_user_id_unique').on(table.userId),
  uniqueIndex('team_trial_reservation_team_id_unique').on(table.teamId),
]));

// Machine credentials for the public API / MCP. D1 is the source of truth; KV only caches a
// resolved snapshot (src/utils/kv-api-key.ts). Only the SHA-256 hash of the secret is stored —
// `keyPrefix` + `last4` exist purely so the UI can identify a key it can never show again.
export const apiKeyTable = sqliteTable("api_key", {
  ...commonColumns,
  // Runtime default instead of commonColumns' SQL DEFAULT: new tables must not introduce
  // database-level defaults (see CLAUDE.md D1 schema-change safety).
  updateCounter: integer().$defaultFn(() => 0).$onUpdate(() => sql`updateCounter + 1`),
  id: text().primaryKey().$defaultFn(() => `akey_${createRandomId()}`).notNull(),
  userId: text().notNull().references(() => userTable.id),
  // Null = a personal key. Set = the key's audience: creating it needs MANAGE_API_KEYS, and it may
  // only ever act on that one team — never another, and never on account-level operations.
  teamId: text().references(() => teamTable.id),
  name: text({ length: 255 }).notNull(),
  keyHash: text({ length: 64 }).notNull(),
  keyPrefix: text({ length: 32 }).notNull(),
  last4: text({ length: 8 }).notNull(),
  // Snapshot of the granted scopes (JSON array), not resolved permissions: scopes only narrow
  // what the owner may do, and team authorization stays D1-authoritative at call time.
  scopes: text({ mode: "json" }).$type<string[]>().notNull(),
  expiresAt: integer({ mode: "timestamp" }),
  revokedAt: integer({ mode: "timestamp" }),
  // Throttled write (at most once per cache generation), so it is a usage hint, not an audit log.
  lastUsedAt: integer({ mode: "timestamp" }),
}, (table) => ([
  // Independent unique index: the hash is the only lookup key on the authentication hot path.
  uniqueIndex('api_key_key_hash_unique').on(table.keyHash),
  index('api_key_user_id_idx').on(table.userId),
  index('api_key_team_id_idx').on(table.teamId),
]));

export type OAuthAppRegistrationSource = "cimd" | "dcr" | "portal";

// Administrative identity and verification mirror for OAuth clients. Provider KV authenticates
// DCR clients; its separate client and grant records hold data this row cannot reconstruct. Each
// client ID stays distinct, so verification never transfers between similar registrations.
export const oauthAppTable = sqliteTable("oauth_app", {
  ...commonColumns,
  // Runtime default instead of commonColumns' SQL DEFAULT: new tables must not introduce
  // database-level defaults (see CLAUDE.md D1 schema-change safety).
  updateCounter: integer().$defaultFn(() => 0).$onUpdate(() => sql`updateCounter + 1`),
  id: text().primaryKey().$defaultFn(() => `oapp_${createRandomId()}`).notNull(),
  // The provider's client identifier; for CIMD clients this is the metadata document URL.
  clientId: text().notNull(),
  ownerUserId: text().references(() => userTable.id),
  ownerTeamId: text().references(() => teamTable.id),
  name: text(),
  logoUri: text(),
  // JSON array, mirrored from the registration so the consent screen can show the callback
  // domain even after the KV client record has expired.
  redirectUris: text({ mode: "json" }).$type<string[]>(),
  tokenEndpointAuthMethod: text(),
  secretHash: text(),
  // 'cimd' (URL identity), 'dcr' (self-registered), or 'portal' (operator-created). Plain text,
  // not an enum: SQLite CHECK constraints would force a rebuild to extend the set.
  registrationSource: text().$type<OAuthAppRegistrationSource>(),
  /** Null = unverified. Admin verification unlocks all scopes and renews DCR registrations. */
  verifiedAt: integer({ mode: "timestamp" }),
  /** Last renewal ATTEMPT (null = never): the sweep's scan order, advanced even when it failed. */
  lastRenewedAt: integer({ mode: "timestamp" }),
}, (table) => ([
  // Independent unique index rather than a column constraint: index changes never rebuild.
  uniqueIndex('oauth_app_client_id_unique').on(table.clientId),
  index('oauth_app_verified_at_idx').on(table.verifiedAt),
  index('oauth_app_source_verified_updated_at_idx').on(
    table.registrationSource,
    table.verifiedAt,
    table.updatedAt,
  ),
]));

export const cmsMediaTable = sqliteTable("cms_media", {
  ...commonColumns,
  id: text().primaryKey().$defaultFn(() => `cms_mda_${createRandomId()}`).notNull(),
  fileName: text().notNull(),
  mimeType: text().notNull(),
  sizeInBytes: integer().notNull(),
  bucketKey: text().notNull(),
  width: integer(),
  height: integer(),
  alt: text(),
  uploadedBy: text().notNull().references(() => userTable.id),
}, (table) => ([
  // Index for filtering by mime type (e.g., get all images, videos, etc.)
  index('cms_media_mime_type_idx').on(table.mimeType),
  // Index for sorting by creation date (most recent uploads)
  index('cms_media_created_at_idx').on(table.createdAt),
  // Index for finding all media uploaded by a user
  index('cms_media_uploaded_by_idx').on(table.uploadedBy),
  uniqueIndex('cms_media_bucketKey_unique').on(table.bucketKey),
]));

const cmsEntryCommonColumns = {
  title: text().notNull(),
  content: text({ mode: 'json' }).$type<JSONContent>().notNull(),
  fields: text({ mode: 'json' }).default('{}').$type<Record<string, unknown>>().notNull(),
  slug: text().notNull(),
  seoDescription: text(),
  status: text({
    enum: cmsEntryStatusTuple,
  }).notNull().$type<CmsEntryStatus>().notNull(),
  publishedAt: integer({ mode: 'timestamp' }),
  featuredImageId: text().references(() => cmsMediaTable.id, { onDelete: 'set null' }),
  createdBy: text().notNull().references(() => userTable.id),
};

// Exported so a write can link child rows to a new entry inside one batch.
export function createCmsEntryId(): string {
  return `cms_ent_${createRandomId()}`;
}

export const cmsEntryTable = sqliteTable("cms_entry", {
  ...commonColumns,
  id: text().primaryKey().$defaultFn(createCmsEntryId).notNull(),
  collection: text().$type<CollectionsUnion>().notNull(),
  ...cmsEntryCommonColumns,
  status: text({
    enum: cmsEntryStatusTuple,
  }).default(CMS_ENTRY_STATUS.DRAFT).$type<CmsEntryStatus>().notNull(), // Override status to add default
  // Language of this entry. Translations of one logical entry share (collection, slug)
  // and differ by locale. The shared default keeps existing rows valid and inert.
  locale: text().$type<Locale>().notNull().default(DEFAULT_LOCALE),
  // Snapshot of the canonical (default-locale) source's per-field content hashes, captured when this
  // translation was created or last refreshed. Compared against the source's live hashes to flag stale
  // translations in the editor. Null on the source row itself and on legacy/pre-feature rows (treated as "not stale").
  sourceContentHashes: text({ mode: "json" }).$type<SourceContentHashes | null>(),
}, (table) => ([
  // Index for filtering by status (published vs draft vs archived)
  index('cms_entry_status_idx').on(table.status),

  // Index for slug lookups (finding specific entries by slug)
  index('cms_entry_slug_idx').on(table.slug),

  // Was (collection, slug); now scoped by locale so each language has its own row.
  uniqueIndex('cms_entry_collection_slug_locale_unique').on(table.collection, table.slug, table.locale),

  // Listing queries: published entries for a collection in a locale.
  index('cms_entry_collection_locale_status_created_at_idx').on(
    table.collection,
    table.locale,
    table.status,
    table.createdAt,
  ),

  // Composite index for author + status (e.g., "my drafts")
  index('cms_entry_created_by_status_idx').on(table.createdBy, table.status),

  // Index for sorting by creation date (most recent entries)
  index('cms_entry_created_at_idx').on(table.createdAt),

  // Composite index for collection + status + created date (optimized listing with filters and sorting)
  index('cms_entry_collection_status_created_at_idx').on(table.collection, table.status, table.createdAt),

  // Composite index for collection + created date (optimized listing for admin dashboard)
  index('cms_entry_collection_created_at_idx').on(table.collection, table.createdAt),

  // Locale-scoped listing when the caller intentionally includes every status.
  index('cms_entry_collection_locale_created_at_idx').on(table.collection, table.locale, table.createdAt),

  // Index for featured image lookups
  index('cms_entry_featured_image_idx').on(table.featuredImageId),
]));

export const scheduledJobTable = sqliteTable("scheduled_job", {
  ...commonColumns,
  id: text().primaryKey().$defaultFn(() => `sjob_${createRandomId()}`).notNull(),
  type: text().$type<ScheduledJobType>().notNull(),
  dedupeKey: text().notNull(),
  payload: text({ mode: "json" }).$type<ScheduledJobPayload>().notNull(),
  runAt: integer({ mode: "timestamp" }).notNull(),
}, (table) => ([
  index("scheduled_job_run_at_idx").on(table.runAt),
  uniqueIndex("scheduled_job_type_dedupe_key_unique").on(table.type, table.dedupeKey),
]));

export const cmsNavigationItemTable = sqliteTable("cms_navigation_item", {
  ...commonColumns,
  id: text().primaryKey().$defaultFn(() => `cms_nav_${createRandomId()}`).notNull(),
  navigationKey: text({
    enum: cmsNavigationKeys,
  }).$type<CmsNavigationKey>().notNull(),
  parentId: text(),
  nodeType: text({
    enum: cmsNavigationNodeTypeTuple,
  }).$type<CmsNavigationNodeType>().notNull(),
  title: text().notNull(),
  // Per-locale overrides for `title`, keyed by locale (e.g. { es: "Documentación" }).
  // GROUP/header nodes have no linked entry to borrow a translated title from, so
  // the public tree overlays this for non-default locales; null = untranslated.
  titleTranslations: text({ mode: "json" }).$type<Partial<Record<Locale, string>>>(),
  // Iconify key the admin chose, e.g. "lucide:house". Null = the default icon for the node type.
  icon: text(),
  // The whole `<svg>` document, pinned at save time so the public render never calls the icon
  // service. Written only by `saveCmsNavigationTree`, which sanitizes it first, never by a client.
  iconBody: text({ mode: "json" }).$type<CmsIconBody>(),
  // CSS colour for this node's icon. Null keeps `currentColor`, which follows the text colour,
  // the hover state, and the theme; a value here opts the node out of all three.
  iconColor: text(),
  entryId: text().references(() => cmsEntryTable.id, { onDelete: "cascade" }),
  slugSegment: text(),
  resolvedPath: text(),
  sortOrder: integer().default(0).notNull(),
}, (table) => ([
  index("cms_navigation_item_site_sort_idx").on(table.navigationKey, table.sortOrder, table.createdAt),
  index("cms_navigation_item_parent_id_idx").on(table.parentId),
  uniqueIndex("cms_navigation_item_site_path_unique").on(table.navigationKey, table.resolvedPath),
  uniqueIndex("cms_navigation_item_site_parent_sort_order_unique").on(table.navigationKey, table.parentId, table.sortOrder),
  uniqueIndex("cms_navigation_item_site_entry_unique").on(table.navigationKey, table.entryId),
]));

export const cmsNavigationRedirectTable = sqliteTable("cms_navigation_redirect", {
  ...commonColumns,
  id: text().primaryKey().$defaultFn(() => `cms_red_${createRandomId()}`).notNull(),
  navigationKey: text({
    enum: cmsNavigationKeys,
  }).$type<CmsNavigationKey>().notNull(),
  fromPath: text().notNull(),
  toPath: text().notNull(),
  statusCode: integer().default(307).notNull(),
}, (table) => ([
  uniqueIndex("cms_navigation_redirect_site_from_path_unique").on(table.navigationKey, table.fromPath),
]));

export const cmsEntryVersionTable = sqliteTable("cms_entry_version", {
  ...commonColumns,
  id: text().primaryKey().$defaultFn(() => `cms_ver_${createRandomId()}`).notNull(),
  entryId: text().notNull().references(() => cmsEntryTable.id, { onDelete: 'cascade' }),
  versionNumber: integer().notNull(),
  ...cmsEntryCommonColumns,
}, (table) => ([
  index('cms_entry_version_entry_id_version_idx').on(table.entryId, table.versionNumber),
]));

// Junction table for many-to-many relationship between entries and media
export const cmsEntryMediaTable = sqliteTable("cms_entry_media", {
  ...commonColumns,
  id: text().primaryKey().$defaultFn(() => `cms_em_${createRandomId()}`).notNull(),
  entryId: text().notNull().references(() => cmsEntryTable.id, { onDelete: 'cascade' }),
  mediaId: text().notNull().references(() => cmsMediaTable.id, { onDelete: 'cascade' }),
  position: integer(),
  caption: text(),
}, (table) => ([
  // Index for finding all entries using a media item
  index('cms_entry_media_media_entry_idx').on(table.mediaId, table.entryId),
  // Unique index to prevent the same media from being attached to the same entry multiple times
  uniqueIndex('cms_entry_media_entry_media_unique').on(table.entryId, table.mediaId),
]));

export const cmsTagTable = sqliteTable("cms_tag", {
  ...commonColumns,
  id: text().primaryKey().$defaultFn(() => `ctag_${createRandomId()}`).notNull(),
  name: text().notNull(),
  slug: text().notNull(),
  description: text(),
  color: text(),
  // Language of this tag. Translations of one logical tag share `slug` and differ
  // by locale (mirrors cmsEntryTable). The shared default keeps existing rows valid.
  locale: text().$type<Locale>().notNull().default(DEFAULT_LOCALE),
  createdBy: text().notNull().references(() => userTable.id),
}, (table) => ([
  // Was global (name)/(slug); now scoped by locale so each language has its own row.
  uniqueIndex('cms_tag_name_locale_unique').on(table.name, table.locale),
  uniqueIndex('cms_tag_slug_locale_unique').on(table.slug, table.locale),
  index('cms_tag_locale_created_at_idx').on(table.locale, table.createdAt),
]));

// Junction table for many-to-many relationship between entries and tags
export const cmsEntryTagTable = sqliteTable("cms_entry_tag", {
  ...commonColumns,
  id: text().primaryKey().$defaultFn(() => `cet_${createRandomId()}`).notNull(),
  entryId: text().notNull().references(() => cmsEntryTable.id, { onDelete: 'cascade' }),
  tagId: text().notNull().references(() => cmsTagTable.id, { onDelete: 'cascade' }),
}, (table) => ([
  index('cms_entry_tag_tag_entry_idx').on(table.tagId, table.entryId),
  uniqueIndex('cms_entry_tag_unique').on(table.entryId, table.tagId),
]));

const relationSchema = {
  adminAlertCommentTable,
  adminAlertTable,
  adminNotificationPreferenceTable,
  adminPushDeviceSettingTable,
  apiKeyTable,
  bannedEmailTable,
  cmsNavigationItemTable,
  cmsNavigationRedirectTable,
  cmsEntryMediaTable,
  cmsEntryTable,
  cmsEntryTagTable,
  cmsEntryVersionTable,
  cmsMediaTable,
  cmsTagTable,
  heartbeatCheckTable,
  oauthAppTable,
  passKeyCredentialTable,
  pushSubscriptionTable,
  scheduledJobTable,
  teamInvitationTable,
  teamMembershipTable,
  teamRoleTable,
  teamTable,
  teamTrialReservationTable,
  userBanEventTable,
  userTable,
};

export const relations = defineRelations(relationSchema, (r) => ({
  adminAlertCommentTable: {
    user: r.one.userTable({
      from: r.adminAlertCommentTable.userId,
      to: r.userTable.id,
      optional: false,
    }),
  },
  pushSubscriptionTable: {
    user: r.one.userTable({
      from: r.pushSubscriptionTable.userId,
      to: r.userTable.id,
      optional: false,
    }),
    // One row at most: admin_push_device_setting_push_subscription_id_unique makes this a 1:0..1 edge.
    adminSettings: r.one.adminPushDeviceSettingTable({
      from: r.pushSubscriptionTable.id,
      to: r.adminPushDeviceSettingTable.pushSubscriptionId,
    }),
  },
  adminNotificationPreferenceTable: {
    user: r.one.userTable({
      from: r.adminNotificationPreferenceTable.userId,
      to: r.userTable.id,
      optional: false,
    }),
  },
  adminPushDeviceSettingTable: {
    pushSubscription: r.one.pushSubscriptionTable({
      from: r.adminPushDeviceSettingTable.pushSubscriptionId,
      to: r.pushSubscriptionTable.id,
      optional: false,
    }),
    user: r.one.userTable({
      from: r.adminPushDeviceSettingTable.userId,
      to: r.userTable.id,
      optional: false,
    }),
  },
  apiKeyTable: {
    user: r.one.userTable({
      from: r.apiKeyTable.userId,
      to: r.userTable.id,
      optional: false,
    }),
    team: r.one.teamTable({
      from: r.apiKeyTable.teamId,
      to: r.teamTable.id,
    }),
  },
  oauthAppTable: {
    ownerUser: r.one.userTable({
      from: r.oauthAppTable.ownerUserId,
      to: r.userTable.id,
    }),
    ownerTeam: r.one.teamTable({
      from: r.oauthAppTable.ownerTeamId,
      to: r.teamTable.id,
    }),
  },
  cmsMediaTable: {
    entryMedia: r.many.cmsEntryMediaTable({
      from: r.cmsMediaTable.id,
      to: r.cmsEntryMediaTable.mediaId,
    }),
    featuredInEntries: r.many.cmsEntryTable({
      from: r.cmsMediaTable.id,
      to: r.cmsEntryTable.featuredImageId,
    }),
    featuredInEntryVersions: r.many.cmsEntryVersionTable({
      from: r.cmsMediaTable.id,
      to: r.cmsEntryVersionTable.featuredImageId,
    }),
    uploadedByUser: r.one.userTable({
      from: r.cmsMediaTable.uploadedBy,
      to: r.userTable.id,
      optional: false,
    }),
  },
  cmsEntryMediaTable: {
    entry: r.one.cmsEntryTable({
      from: r.cmsEntryMediaTable.entryId,
      to: r.cmsEntryTable.id,
      optional: false,
    }),
    media: r.one.cmsMediaTable({
      from: r.cmsEntryMediaTable.mediaId,
      to: r.cmsMediaTable.id,
      optional: false,
    }),
  },
  cmsTagTable: {
    entries: r.many.cmsEntryTagTable({
      from: r.cmsTagTable.id,
      to: r.cmsEntryTagTable.tagId,
    }),
    createdByUser: r.one.userTable({
      from: r.cmsTagTable.createdBy,
      to: r.userTable.id,
      optional: false,
    }),
  },
  cmsEntryTagTable: {
    entry: r.one.cmsEntryTable({
      from: r.cmsEntryTagTable.entryId,
      to: r.cmsEntryTable.id,
      optional: false,
    }),
    tag: r.one.cmsTagTable({
      from: r.cmsEntryTagTable.tagId,
      to: r.cmsTagTable.id,
      optional: false,
    }),
  },
  cmsEntryTable: {
    createdByUser: r.one.userTable({
      from: r.cmsEntryTable.createdBy,
      to: r.userTable.id,
      optional: false,
    }),
    featuredImage: r.one.cmsMediaTable({
      from: r.cmsEntryTable.featuredImageId,
      to: r.cmsMediaTable.id,
    }),
    entryMedia: r.many.cmsEntryMediaTable({
      from: r.cmsEntryTable.id,
      to: r.cmsEntryMediaTable.entryId,
    }),
    tags: r.many.cmsEntryTagTable({
      from: r.cmsEntryTable.id,
      to: r.cmsEntryTagTable.entryId,
    }),
    versions: r.many.cmsEntryVersionTable({
      from: r.cmsEntryTable.id,
      to: r.cmsEntryVersionTable.entryId,
    }),
    navigationItems: r.many.cmsNavigationItemTable({
      from: r.cmsEntryTable.id,
      to: r.cmsNavigationItemTable.entryId,
    }),
  },
  cmsEntryVersionTable: {
    entry: r.one.cmsEntryTable({
      from: r.cmsEntryVersionTable.entryId,
      to: r.cmsEntryTable.id,
      optional: false,
    }),
    createdByUser: r.one.userTable({
      from: r.cmsEntryVersionTable.createdBy,
      to: r.userTable.id,
      optional: false,
    }),
    featuredImage: r.one.cmsMediaTable({
      from: r.cmsEntryVersionTable.featuredImageId,
      to: r.cmsMediaTable.id,
    }),
  },
  cmsNavigationItemTable: {
    entry: r.one.cmsEntryTable({
      from: r.cmsNavigationItemTable.entryId,
      to: r.cmsEntryTable.id,
    }),
    // parentId carries no database-level FK (a self-referencing constraint would make any
    // future rebuild of this table order-dependent); the tree is enforced in app code.
    parent: r.one.cmsNavigationItemTable({
      from: r.cmsNavigationItemTable.parentId,
      to: r.cmsNavigationItemTable.id,
    }),
    children: r.many.cmsNavigationItemTable({
      from: r.cmsNavigationItemTable.id,
      to: r.cmsNavigationItemTable.parentId,
    }),
  },
  teamTable: {
    memberships: r.many.teamMembershipTable({
      from: r.teamTable.id,
      to: r.teamMembershipTable.teamId,
    }),
    invitations: r.many.teamInvitationTable({
      from: r.teamTable.id,
      to: r.teamInvitationTable.teamId,
    }),
    roles: r.many.teamRoleTable({
      from: r.teamTable.id,
      to: r.teamRoleTable.teamId,
    }),
    apiKeys: r.many.apiKeyTable({
      from: r.teamTable.id,
      to: r.apiKeyTable.teamId,
    }),
    ownedOAuthApps: r.many.oauthAppTable({
      from: r.teamTable.id,
      to: r.oauthAppTable.ownerTeamId,
    }),
    // One row at most: team_trial_reservation_team_id_unique makes this a 1:0..1 edge.
    trialReservation: r.one.teamTrialReservationTable({
      from: r.teamTable.id,
      to: r.teamTrialReservationTable.teamId,
    }),
  },
  teamRoleTable: {
    team: r.one.teamTable({
      from: r.teamRoleTable.teamId,
      to: r.teamTable.id,
      optional: false,
    }),
  },
  teamMembershipTable: {
    team: r.one.teamTable({
      from: r.teamMembershipTable.teamId,
      to: r.teamTable.id,
      optional: false,
    }),
    user: r.one.userTable({
      from: r.teamMembershipTable.userId,
      to: r.userTable.id,
      optional: false,
    }),
    invitedByUser: r.one.userTable({
      from: r.teamMembershipTable.invitedBy,
      to: r.userTable.id,
    }),
  },
  teamInvitationTable: {
    team: r.one.teamTable({
      from: r.teamInvitationTable.teamId,
      to: r.teamTable.id,
      optional: false,
    }),
    invitedByUser: r.one.userTable({
      from: r.teamInvitationTable.invitedBy,
      to: r.userTable.id,
      optional: false,
    }),
    acceptedByUser: r.one.userTable({
      from: r.teamInvitationTable.acceptedBy,
      to: r.userTable.id,
    }),
  },
  teamTrialReservationTable: {
    team: r.one.teamTable({
      from: r.teamTrialReservationTable.teamId,
      to: r.teamTable.id,
      optional: false,
    }),
    user: r.one.userTable({
      from: r.teamTrialReservationTable.userId,
      to: r.userTable.id,
      optional: false,
    }),
  },
  userTable: {
    apiKeys: r.many.apiKeyTable({
      from: r.userTable.id,
      to: r.apiKeyTable.userId,
    }),
    pushSubscriptions: r.many.pushSubscriptionTable({
      from: r.userTable.id,
      to: r.pushSubscriptionTable.userId,
    }),
    adminPushDeviceSettings: r.many.adminPushDeviceSettingTable({
      from: r.userTable.id,
      to: r.adminPushDeviceSettingTable.userId,
    }),
    adminAlertComments: r.many.adminAlertCommentTable({
      from: r.userTable.id,
      to: r.adminAlertCommentTable.userId,
    }),
    // One row at most: admin_notification_preference_user_id_unique makes this a 1:0..1 edge.
    adminNotificationPreference: r.one.adminNotificationPreferenceTable({
      from: r.userTable.id,
      to: r.adminNotificationPreferenceTable.userId,
    }),
    passkeys: r.many.passKeyCredentialTable({
      from: r.userTable.id,
      to: r.passKeyCredentialTable.userId,
    }),
    ownedOAuthApps: r.many.oauthAppTable({
      from: r.userTable.id,
      to: r.oauthAppTable.ownerUserId,
    }),
    teamMemberships: r.many.teamMembershipTable({
      from: r.userTable.id,
      to: r.teamMembershipTable.userId,
    }),
    invitedTeamMemberships: r.many.teamMembershipTable({
      from: r.userTable.id,
      to: r.teamMembershipTable.invitedBy,
    }),
    sentTeamInvitations: r.many.teamInvitationTable({
      from: r.userTable.id,
      to: r.teamInvitationTable.invitedBy,
    }),
    acceptedTeamInvitations: r.many.teamInvitationTable({
      from: r.userTable.id,
      to: r.teamInvitationTable.acceptedBy,
    }),
    // One row at most: team_trial_reservation_user_id_unique makes this a 1:0..1 edge.
    trialReservation: r.one.teamTrialReservationTable({
      from: r.userTable.id,
      to: r.teamTrialReservationTable.userId,
    }),
    cmsEntries: r.many.cmsEntryTable({
      from: r.userTable.id,
      to: r.cmsEntryTable.createdBy,
    }),
    cmsEntryVersions: r.many.cmsEntryVersionTable({
      from: r.userTable.id,
      to: r.cmsEntryVersionTable.createdBy,
    }),
    cmsMedia: r.many.cmsMediaTable({
      from: r.userTable.id,
      to: r.cmsMediaTable.uploadedBy,
    }),
    cmsTags: r.many.cmsTagTable({
      from: r.userTable.id,
      to: r.cmsTagTable.createdBy,
    }),
    banEvents: r.many.userBanEventTable({
      from: r.userTable.id,
      to: r.userBanEventTable.userId,
    }),
  },
  userBanEventTable: {
    user: r.one.userTable({
      from: r.userBanEventTable.userId,
      to: r.userTable.id,
      optional: false,
    }),
  },
  passKeyCredentialTable: {
    user: r.one.userTable({
      from: r.passKeyCredentialTable.userId,
      to: r.userTable.id,
      optional: false,
    }),
  },
}));

// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle schema model types are exported as app/tooling contracts.
export type User = InferSelectModel<typeof userTable>;
// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle schema model types are exported as app/tooling contracts.
export type PassKeyCredential = InferSelectModel<typeof passKeyCredentialTable>;
// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle schema model types are exported as app/tooling contracts.
export type Team = InferSelectModel<typeof teamTable>;
// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle schema model types are exported as app/tooling contracts.
export type TeamMembership = InferSelectModel<typeof teamMembershipTable>;
// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle schema model types are exported as app/tooling contracts.
export type TeamRole = InferSelectModel<typeof teamRoleTable>;
// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle schema model types are exported as app/tooling contracts.
export type TeamInvitation = InferSelectModel<typeof teamInvitationTable>;
// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle schema model types are exported as app/tooling contracts.
export type TeamTrialReservation = InferSelectModel<typeof teamTrialReservationTable>;
// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle schema model types are exported as app/tooling contracts.
export type ApiKey = InferSelectModel<typeof apiKeyTable>;
// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle schema model types are exported as app/tooling contracts.
export type OAuthApp = InferSelectModel<typeof oauthAppTable>;
// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle schema model types are exported as app/tooling contracts.
export type CmsEntry = InferSelectModel<typeof cmsEntryTable>;
// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle schema model types are exported as app/tooling contracts.
export type CmsMedia = InferSelectModel<typeof cmsMediaTable>;
// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle schema model types are exported as app/tooling contracts.
export type CmsEntryMedia = InferSelectModel<typeof cmsEntryMediaTable>;
// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle schema model types are exported as app/tooling contracts.
export type CmsTag = InferSelectModel<typeof cmsTagTable>;
// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle schema model types are exported as app/tooling contracts.
export type CmsEntryTag = InferSelectModel<typeof cmsEntryTagTable>;
// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle schema model types are exported as app/tooling contracts.
export type CmsEntryVersion = InferSelectModel<typeof cmsEntryVersionTable>;
// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle schema model types are exported as app/tooling contracts.
export type CmsNavigationItem = InferSelectModel<typeof cmsNavigationItemTable>;
// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle schema model types are exported as app/tooling contracts.
export type CmsNavigationRedirect = InferSelectModel<typeof cmsNavigationRedirectTable>;
// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle schema model types are exported as app/tooling contracts.
export type ScheduledJob = InferSelectModel<typeof scheduledJobTable>;
// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle schema model types are exported as app/tooling contracts.
export type UserBanEvent = InferSelectModel<typeof userBanEventTable>;
// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle schema model types are exported as app/tooling contracts.
export type BannedEmail = InferSelectModel<typeof bannedEmailTable>;
// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle schema model types are exported as app/tooling contracts.
export type AdminAlert = InferSelectModel<typeof adminAlertTable>;
// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle schema model types are exported as app/tooling contracts.
export type AdminAlertComment = InferSelectModel<typeof adminAlertCommentTable>;
// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle schema model types are exported as app/tooling contracts.
export type PushSubscription = InferSelectModel<typeof pushSubscriptionTable>;
// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle schema model types are exported as app/tooling contracts.
export type AdminPushDeviceSetting = InferSelectModel<typeof adminPushDeviceSettingTable>;
// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle schema model types are exported as app/tooling contracts.
export type AdminNotificationPreference = InferSelectModel<typeof adminNotificationPreferenceTable>;
// oxlint-disable-next-line project/no-unused-module-exports -- Drizzle schema model types are exported as app/tooling contracts.
export type HeartbeatCheck = InferSelectModel<typeof heartbeatCheckTable>;
