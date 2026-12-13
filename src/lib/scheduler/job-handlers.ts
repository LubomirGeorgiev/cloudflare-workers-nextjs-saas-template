import {
  SCHEDULED_JOB_TYPES,
  adminAlertCommentNotifyJobPayloadSchema,
  adminAlertPushJobPayloadSchema,
  billingCancelSubscriptionJobPayloadSchema,
  billingEuWithdrawalResumeJobPayloadSchema,
  cmsPublishEntryJobPayloadSchema,
  cmsRepurgeJobPayloadSchema,
  emailSendJobPayloadSchema,
  teamSessionsRefreshJobPayloadSchema,
  type ScheduledQueueMessage,
} from "@/lib/scheduler/jobs";
import { cancelTeamSubscriptionAsAdmin } from "@/lib/admin/team-billing-admin";
import { resumeWithdrawal } from "@/lib/billing/eu-withdrawal";
import { processAdminAlertCommentNotifyJob } from "@/lib/push/alert-comment-notify-job";
import { processAdminAlertPushJob } from "@/lib/push/alert-push-job";
import { getKnownCmsCollectionSlug, repurgeCmsCaches } from "@/lib/cms/cms-cache-invalidation";
import { hasCmsCachePurgeFailed } from "@/lib/cms/cms-cache-purge-report";
import { publishScheduledCmsEntryIfDue } from "@/lib/cms/cms-scheduled-publishing";
import { sendEmailJob } from "@/utils/email";
import { refreshTeamMemberSessions } from "@/utils/kv-session";
import { v } from "@/lib/validation";

// The queue payload carries ids only, so the staff reason cannot travel with it. Stripe records
// this instead, and the ban event itself holds the reason a person wrote.
const BAN_CANCEL_RETRY_REASON = "Cancelled by staff (retry of a cancellation that failed inline)";

export async function runScheduledJob(message: ScheduledJobRun): Promise<void> {
  switch (message.type) {
    case SCHEDULED_JOB_TYPES.ADMIN_ALERT_PUSH: {
      const payload = v.parse(adminAlertPushJobPayloadSchema, message.payload);

      await processAdminAlertPushJob({
        alertId: payload.alertId,
        deliveryVersion: payload.deliveryVersion,
        attempts: message.attempts ?? 1,
      });
      return;
    }
    case SCHEDULED_JOB_TYPES.ADMIN_ALERT_COMMENT_NOTIFY: {
      const payload = v.parse(adminAlertCommentNotifyJobPayloadSchema, message.payload);

      await processAdminAlertCommentNotifyJob(payload);
      return;
    }
    case SCHEDULED_JOB_TYPES.BILLING_CANCEL_SUBSCRIPTION: {
      const payload = v.parse(billingCancelSubscriptionJobPayloadSchema, message.payload);

      await cancelTeamSubscriptionAsAdmin({
        teamId: payload.teamId,
        subscriptionId: payload.subscriptionId,
        reason: BAN_CANCEL_RETRY_REASON,
      });
      return;
    }
    case SCHEDULED_JOB_TYPES.BILLING_EU_WITHDRAWAL_RESUME: {
      const payload = v.parse(billingEuWithdrawalResumeJobPayloadSchema, message.payload);

      await resumeWithdrawal({
        teamId: payload.teamId,
        subscriptionId: payload.subscriptionId,
        scheduledFor: message.runAt,
        now: new Date(),
      });
      return;
    }
    case SCHEDULED_JOB_TYPES.CMS_PUBLISH_ENTRY: {
      const payload = v.parse(cmsPublishEntryJobPayloadSchema, message.payload);

      await publishScheduledCmsEntryIfDue({
        entryId: payload.entryId,
      });
      return;
    }
    case SCHEDULED_JOB_TYPES.CMS_REPURGE: {
      const payload = v.parse(cmsRepurgeJobPayloadSchema, message.payload);

      const outcome = await repurgeCmsCaches({
        entries: payload.entries.map(({ collection, slug }) => ({
          collection: getKnownCmsCollectionSlug(collection),
          slug,
        })),
        entryChange: payload.entryChange,
        knownPagePathnames: payload.knownPagePathnames,
        navigationKeys: payload.navigationKeys,
        scopes: payload.scopes,
      });

      // A throw makes the consumer retry, up to the queue's `max_retries`. A missing config never
      // heals on retry, so only a failed purge throws.
      if (hasCmsCachePurgeFailed(outcome)) {
        throw new Error(`CMS repurge failed: ${JSON.stringify(outcome)}`);
      }
      return;
    }
    case SCHEDULED_JOB_TYPES.EMAIL_SEND: {
      const payload = v.parse(emailSendJobPayloadSchema, message.payload);

      await sendEmailJob({ payload, dedupeKey: message.dedupeKey });
      return;
    }
    case SCHEDULED_JOB_TYPES.TEAM_SESSIONS_REFRESH: {
      const payload = v.parse(teamSessionsRefreshJobPayloadSchema, message.payload);

      await refreshTeamMemberSessions(payload.teamId);
      return;
    }
  }

  throw new Error("Unknown scheduled job type");
}

/** A queue message and the attempt of this run. A caller outside the queue consumer omits `attempts`. */
type ScheduledJobRun = ScheduledQueueMessage & { attempts?: number };
