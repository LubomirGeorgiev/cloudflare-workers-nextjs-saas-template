import { maxString, trimmedString, v } from "@/lib/validation";
import { cmsNavigationKeys } from "@/../cms.config";
import { BAN_REASON_MAX_LENGTH, ID_MAX_LENGTH, NAME_MAX_LENGTH, SLUG_MAX_LENGTH, TEAM_NAME_MAX_LENGTH } from "@/constants";
import { CONSENT_TEXT_MAX_LENGTH, WITHDRAWAL_REFUND_KINDS } from "@/constants/eu-withdrawal";
import { DEFAULT_LOCALE, LOCALES } from "@/i18n/config";
import {
  ADMIN_ALERT_COMMENT_EVENTS,
  ADMIN_ALERT_COMMENT_MENTIONS_MAX,
} from "@/lib/admin-alerts/alert-comment-rules";
import {
  CMS_ENTRY_CHANGE_VALUES,
  CMS_ENTRY_CHANGES,
  CMS_INVALIDATION_SCOPE_VALUES,
} from "@/lib/cms/cms-invalidation-scopes";

export const SCHEDULED_JOB_TYPES = {
  ADMIN_ALERT_PUSH: "admin-alert.push",
  ADMIN_ALERT_COMMENT_NOTIFY: "admin-alert-comment.notify",
  BILLING_CANCEL_SUBSCRIPTION: "billing.cancel-subscription",
  BILLING_EU_WITHDRAWAL_RESUME: "billing.eu-withdrawal-resume",
  CMS_PUBLISH_ENTRY: "cms.publish-entry",
  // The value keeps its first name, so a message queued by the previous deploy still routes here.
  CMS_REPURGE: "cms.repurge-entries",
  EMAIL_SEND: "email.send",
  TEAM_SESSIONS_REFRESH: "team.sessions-refresh",
} as const;

export type ScheduledJobType = typeof SCHEDULED_JOB_TYPES[keyof typeof SCHEDULED_JOB_TYPES];
export type SchedulerQueue = Cloudflare.Env["SCHEDULER_QUEUE"];

export const EMAIL_TEMPLATE_TYPES = {
  EMAIL_VERIFICATION: "email-verification",
  PASSWORD_RESET: "password-reset",
  TEAM_INVITATION: "team-invitation",
  BAN_NOTICE: "ban-notice",
  UNBAN_NOTICE: "unban-notice",
  // Sent to every team owner once per change of the subscription status.
  PAYMENT_PAST_DUE: "payment-past-due",
  PAYMENT_UNPAID: "payment-unpaid",
  // The EU order confirmation, sent once when a subscription first becomes active or trialing.
  ORDER_CONFIRMATION: "order-confirmation",
  // The EU withdrawal receipt, sent to the user who withdrew.
  WITHDRAWAL_RECEIPT: "withdrawal-receipt",
  // An error admin alert, sent to each live admin who opted in (src/lib/push/alert-push-job.ts).
  ADMIN_ALERT: "admin-alert",
  // A comment that mentions an admin or follows their comment (src/lib/push/alert-comment-notify-job.ts).
  ADMIN_ALERT_COMMENT: "admin-alert-comment",
} as const;

const nonEmptyString = v.pipe(v.string(), v.minLength(1));

// Small primitive, safe to carry on the queue payload — the consumer has no
// request context, so it can't resolve locale itself (see renderTransactionalEmail).
const emailLocaleSchema = v.optional(v.picklist(LOCALES), DEFAULT_LOCALE);

export const cmsPublishEntryJobPayloadSchema = v.object({
  entryId: nonEmptyString,
});
type CmsPublishEntryJobPayload = v.InferOutput<typeof cmsPublishEntryJobPayloadSchema>;

// Keeps one message far below the queue's 128 KB message limit, even with long non-ASCII slugs.
export const CMS_REPURGE_ENTRIES_PER_MESSAGE = 25;
// With the entries, a full message stays near 70 KB, even as 3-byte UTF-8.
export const CMS_REPURGE_PATHNAMES_PER_MESSAGE = 10;
export const CMS_REPURGE_PATHNAME_MAX_LENGTH = 1024;

// The target of one CMS invalidation. Entries go by collection and slug, because a deleted or
// renamed entry has no row left to load. Pathnames are the pages a write moved or removed.
export const cmsRepurgeJobPayloadSchema = v.pipe(
  v.object({
    entries: v.optional(
      v.pipe(
        v.array(v.object({
          collection: v.pipe(nonEmptyString, v.maxLength(SLUG_MAX_LENGTH)),
          slug: v.pipe(nonEmptyString, v.maxLength(SLUG_MAX_LENGTH)),
        })),
        v.maxLength(CMS_REPURGE_ENTRIES_PER_MESSAGE),
      ),
      [],
    ),
    // Absent on a message queued before this field existed.
    entryChange: v.optional(v.picklist(CMS_ENTRY_CHANGE_VALUES), CMS_ENTRY_CHANGES.CONTENT),
    knownPagePathnames: v.optional(
      v.pipe(
        v.array(v.pipe(nonEmptyString, v.maxLength(CMS_REPURGE_PATHNAME_MAX_LENGTH))),
        v.maxLength(CMS_REPURGE_PATHNAMES_PER_MESSAGE),
      ),
      [],
    ),
    navigationKeys: v.optional(
      v.pipe(v.array(v.picklist(cmsNavigationKeys)), v.maxLength(cmsNavigationKeys.length)),
      [],
    ),
    scopes: v.optional(
      v.pipe(
        v.array(v.picklist(CMS_INVALIDATION_SCOPE_VALUES)),
        v.maxLength(CMS_INVALIDATION_SCOPE_VALUES.length),
      ),
      [],
    ),
  }),
  v.check(
    ({ entries, knownPagePathnames, navigationKeys, scopes }) =>
      entries.length + knownPagePathnames.length + navigationKeys.length + scopes.length > 0,
    "A CMS repurge names at least one entry, page, navigation, or scope",
  ),
);
// Input form: a later message of a split write carries no navigations or scopes.
type CmsRepurgeJobPayload = v.InferInput<typeof cmsRepurgeJobPayloadSchema>;
export type CmsRepurgeTarget = v.InferOutput<typeof cmsRepurgeJobPayloadSchema>;

// The Web Push of one alert occurrence. `deliveryVersion` is the enqueue time in whole seconds:
// the job writes it to `pushedAt` as its claim (src/lib/push/alert-push-job.ts).
export const adminAlertPushJobPayloadSchema = v.object({
  alertId: v.pipe(nonEmptyString, v.maxLength(ID_MAX_LENGTH)),
  deliveryVersion: v.pipe(v.number(), v.integer(), v.minValue(0)),
});
type AdminAlertPushJobPayload = v.InferOutput<typeof adminAlertPushJobPayloadSchema>;

// The notifications about one comment. Ids only: the job loads the comment and the recipients at
// send time. `addedMentionIds` is for an edit: only the mentions that the edit added.
export const adminAlertCommentNotifyJobPayloadSchema = v.object({
  commentId: v.pipe(nonEmptyString, v.maxLength(ID_MAX_LENGTH)),
  event: v.picklist(Object.values(ADMIN_ALERT_COMMENT_EVENTS)),
  addedMentionIds: v.optional(
    v.pipe(
      v.array(v.pipe(nonEmptyString, v.maxLength(ID_MAX_LENGTH))),
      v.maxLength(ADMIN_ALERT_COMMENT_MENTIONS_MAX),
    ),
    [],
  ),
  // The enqueue time in whole seconds. The email dedupe key holds it.
  deliveryVersion: v.pipe(v.number(), v.integer(), v.minValue(0)),
});
type AdminAlertCommentNotifyJobPayload = v.InferOutput<typeof adminAlertCommentNotifyJobPayloadSchema>;

export const teamSessionsRefreshJobPayloadSchema = v.object({
  teamId: nonEmptyString,
});
type TeamSessionsRefreshJobPayload = v.InferOutput<typeof teamSessionsRefreshJobPayloadSchema>;

// Retry for a Stripe cancel that failed inline, so a ban is never blocked by a network call.
// Ids only, per the queue payload rule: the handler loads whatever else it needs.
export const billingCancelSubscriptionJobPayloadSchema = v.object({
  teamId: nonEmptyString,
  subscriptionId: nonEmptyString,
});
type BillingCancelSubscriptionJobPayload =
  v.InferOutput<typeof billingCancelSubscriptionJobPayloadSchema>;

// Finishes an EU withdrawal that Stripe interrupted after the withdrawal was recorded.
export const billingEuWithdrawalResumeJobPayloadSchema = v.object({
  teamId: nonEmptyString,
  subscriptionId: nonEmptyString,
});
type BillingEuWithdrawalResumeJobPayload =
  v.InferOutput<typeof billingEuWithdrawalResumeJobPayloadSchema>;

const passwordResetEmailJobPayloadSchema = v.object({
  to: nonEmptyString,
  template: v.literal(EMAIL_TEMPLATE_TYPES.PASSWORD_RESET),
  locale: emailLocaleSchema,
  data: v.object({
    resetToken: nonEmptyString,
    username: nonEmptyString,
  }),
});

const emailVerificationJobPayloadSchema = v.object({
  to: nonEmptyString,
  template: v.literal(EMAIL_TEMPLATE_TYPES.EMAIL_VERIFICATION),
  locale: emailLocaleSchema,
  data: v.object({
    verificationToken: nonEmptyString,
    username: nonEmptyString,
  }),
});

const teamInvitationEmailJobPayloadSchema = v.object({
  to: nonEmptyString,
  template: v.literal(EMAIL_TEMPLATE_TYPES.TEAM_INVITATION),
  locale: emailLocaleSchema,
  data: v.object({
    invitationToken: nonEmptyString,
    inviterName: nonEmptyString,
    teamName: nonEmptyString,
  }),
});

// The two staff notices. They have no `locale`, because both are in English (see their templates
// in `src/utils/email.tsx`). They have no field for the internal reason, so it cannot reach the
// email. See "The two reasons" in docs/account-suspension-and-blocklist.md.
const banNoticeEmailJobPayloadSchema = v.object({
  to: nonEmptyString,
  template: v.literal(EMAIL_TEMPLATE_TYPES.BAN_NOTICE),
  data: v.object({
    username: trimmedString({ min: 1, max: NAME_MAX_LENGTH }),
    // The staff-written message to the user. Absent = the notice carries no reason block.
    externalReason: v.optional(maxString(BAN_REASON_MAX_LENGTH)),
    // Whether any team subscription was cancelled, so the notice can say so.
    subscriptionCancelled: v.optional(v.boolean(), false),
  }),
});

const unbanNoticeEmailJobPayloadSchema = v.object({
  to: nonEmptyString,
  template: v.literal(EMAIL_TEMPLATE_TYPES.UNBAN_NOTICE),
  data: v.object({
    username: trimmedString({ min: 1, max: NAME_MAX_LENGTH }),
    externalReason: v.optional(maxString(BAN_REASON_MAX_LENGTH)),
    // Drives the one conditional line. Read from the latest `ban` event's stored count before
    // the unban writes anything.
    cancelledSubscriptionCount: v.optional(v.number(), 0),
  }),
});

// Every notice to a team owner greets the owner, names the team, and links to its pages.
const teamOwnerNoticeFields = {
  username: trimmedString({ min: 1, max: NAME_MAX_LENGTH }),
  teamName: trimmedString({ min: 1, max: TEAM_NAME_MAX_LENGTH }),
  teamSlug: trimmedString({ min: 1, max: SLUG_MAX_LENGTH }),
};

// The two payment notices: paid access stops at past_due, and the team moves to Free at unpaid.
export const PAYMENT_STATUS_EMAIL_TEMPLATES = [
  EMAIL_TEMPLATE_TYPES.PAYMENT_PAST_DUE,
  EMAIL_TEMPLATE_TYPES.PAYMENT_UNPAID,
] as const;

export type PaymentStatusEmailTemplate = (typeof PAYMENT_STATUS_EMAIL_TEMPLATES)[number];

const paymentStatusEmailJobPayloadSchema = v.object({
  to: nonEmptyString,
  template: v.picklist(PAYMENT_STATUS_EMAIL_TEMPLATES),
  locale: emailLocaleSchema,
  data: v.object(teamOwnerNoticeFields),
});

// An instant as `Date.toISOString()` writes it; the renderer formats it in the recipient's locale.
const isoInstantSchema = v.pipe(nonEmptyString, v.maxLength(32), v.isoTimestamp());
const planNameSchema = trimmedString({ min: 1, max: NAME_MAX_LENGTH });

const orderConfirmationEmailJobPayloadSchema = v.object({
  to: nonEmptyString,
  template: v.literal(EMAIL_TEMPLATE_TYPES.ORDER_CONFIRMATION),
  locale: emailLocaleSchema,
  data: v.object({
    ...teamOwnerNoticeFields,
    planName: planNameSchema,
    startedAt: isoInstantSchema,
    // Null for a business or a customer outside the EU/EEA: they get the plain confirmation.
    withdrawal: v.nullable(v.object({
      windowEndsAt: isoInstantSchema,
      // Null when the buyer did not ask for an immediate start.
      consent: v.nullable(v.object({
        at: isoInstantSchema,
        text: v.pipe(nonEmptyString, v.maxLength(CONSENT_TEXT_MAX_LENGTH)),
      })),
    })),
  }),
});

const withdrawalReceiptEmailJobPayloadSchema = v.object({
  to: nonEmptyString,
  template: v.literal(EMAIL_TEMPLATE_TYPES.WITHDRAWAL_RECEIPT),
  locale: emailLocaleSchema,
  data: v.object({
    // The name the user confirmed in the withdrawal dialog. The receipt states it.
    name: trimmedString({ min: 1, max: NAME_MAX_LENGTH }),
    teamName: teamOwnerNoticeFields.teamName,
    planName: planNameSchema,
    startedAt: isoInstantSchema,
    withdrawnAt: isoInstantSchema,
    refund: v.object({
      kind: v.picklist(WITHDRAWAL_REFUND_KINDS),
      // Minor units, as Stripe counts them.
      amount: v.pipe(v.number(), v.integer(), v.minValue(0)),
      currency: v.pipe(v.string(), v.regex(/^[a-z]{3}$/i)),
    }),
  }),
});

// Room for an alert title and its push summary: the severity, the title, and one short code. Also
// for the one line of a comment notification (`buildCommentNotificationText`).
const ADMIN_ALERT_EMAIL_TEXT_MAX_LENGTH = 256;
const adminAlertIdSchema = v.pipe(nonEmptyString, v.maxLength(ID_MAX_LENGTH));

// No `locale`: the admin panel is English-only staff tooling, so this email is English too. A user
// id, not an address: the email job checks the recipient again at send time.
const adminAlertEmailJobPayloadSchema = v.object({
  userId: v.pipe(nonEmptyString, v.maxLength(ID_MAX_LENGTH)),
  template: v.literal(EMAIL_TEMPLATE_TYPES.ADMIN_ALERT),
  data: v.object({
    // The link goes to the page of this alert.
    alertId: adminAlertIdSchema,
    title: trimmedString({ min: 1, max: ADMIN_ALERT_EMAIL_TEXT_MAX_LENGTH }),
    summary: trimmedString({ min: 1, max: ADMIN_ALERT_EMAIL_TEXT_MAX_LENGTH }),
  }),
});

// The same rules as the alert email. The summary names the author and the alert, never the comment.
const adminAlertCommentEmailJobPayloadSchema = v.object({
  userId: v.pipe(nonEmptyString, v.maxLength(ID_MAX_LENGTH)),
  template: v.literal(EMAIL_TEMPLATE_TYPES.ADMIN_ALERT_COMMENT),
  data: v.object({
    alertId: adminAlertIdSchema,
    summary: trimmedString({ min: 1, max: ADMIN_ALERT_EMAIL_TEXT_MAX_LENGTH }),
  }),
});

export const emailSendJobPayloadSchema = v.union([
  passwordResetEmailJobPayloadSchema,
  emailVerificationJobPayloadSchema,
  teamInvitationEmailJobPayloadSchema,
  banNoticeEmailJobPayloadSchema,
  unbanNoticeEmailJobPayloadSchema,
  paymentStatusEmailJobPayloadSchema,
  orderConfirmationEmailJobPayloadSchema,
  withdrawalReceiptEmailJobPayloadSchema,
  adminAlertEmailJobPayloadSchema,
  adminAlertCommentEmailJobPayloadSchema,
]);

export type EmailSendJobPayload = v.InferOutput<typeof emailSendJobPayloadSchema>;

interface ScheduledJobPayloadByType {
  [SCHEDULED_JOB_TYPES.ADMIN_ALERT_PUSH]: AdminAlertPushJobPayload;
  [SCHEDULED_JOB_TYPES.ADMIN_ALERT_COMMENT_NOTIFY]: AdminAlertCommentNotifyJobPayload;
  [SCHEDULED_JOB_TYPES.BILLING_CANCEL_SUBSCRIPTION]: BillingCancelSubscriptionJobPayload;
  [SCHEDULED_JOB_TYPES.BILLING_EU_WITHDRAWAL_RESUME]: BillingEuWithdrawalResumeJobPayload;
  [SCHEDULED_JOB_TYPES.CMS_PUBLISH_ENTRY]: CmsPublishEntryJobPayload;
  [SCHEDULED_JOB_TYPES.CMS_REPURGE]: CmsRepurgeJobPayload;
  [SCHEDULED_JOB_TYPES.EMAIL_SEND]: EmailSendJobPayload;
  [SCHEDULED_JOB_TYPES.TEAM_SESSIONS_REFRESH]: TeamSessionsRefreshJobPayload;
}

export type ScheduledJobPayload<T extends ScheduledJobType = ScheduledJobType> =
  ScheduledJobPayloadByType[T];

type ScheduledQueueMessageFor<T extends ScheduledJobType> = {
  type: T;
  payload: ScheduledJobPayload<T>;
  runAt: string;
  // Set for a D1 job row, which can reach the queue twice (`sendPersistedJob` and the cron), and for
  // an email that its sender keys. A handler that must not repeat its work keys on it (`sendEmailJob`).
  dedupeKey?: string;
};

export type ScheduledQueueMessage = {
  [Type in ScheduledJobType]: ScheduledQueueMessageFor<Type>;
}[ScheduledJobType];

export function createScheduledQueueMessage<T extends ScheduledJobType>({
  payload,
  runAt,
  type,
  dedupeKey,
}: {
  payload: ScheduledJobPayload<T>;
  runAt: Date;
  type: T;
  dedupeKey?: string;
}): ScheduledQueueMessageFor<T> {
  return {
    type,
    payload,
    runAt: runAt.toISOString(),
    ...(dedupeKey === undefined ? {} : { dedupeKey }),
  };
}
