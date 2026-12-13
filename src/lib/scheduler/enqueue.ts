import "server-only";

import { env } from "cloudflare:workers";

import type { AdminAlertCommentEvent } from "@/lib/admin-alerts/alert-comment-rules";
import {
  CMS_REPURGE_ENTRIES_PER_MESSAGE,
  CMS_REPURGE_PATHNAME_MAX_LENGTH,
  CMS_REPURGE_PATHNAMES_PER_MESSAGE,
  type CmsRepurgeTarget,
  createScheduledQueueMessage,
  type EmailSendJobPayload,
  SCHEDULED_JOB_TYPES,
  type ScheduledQueueMessage,
} from "@/lib/scheduler/jobs";
import { scheduleJob } from "@/lib/scheduler/scheduler";
import { chunk } from "@/utils/chunk";

// A `sendBatch` call takes at most 256 KB. Three full repurge messages stay below it.
const CMS_REPURGE_MESSAGES_PER_SEND = 3;
/** A `sendBatch` call takes at most 100 messages. */
export const QUEUE_MESSAGES_PER_SEND = 100;

// Refreshing member sessions fans out to D1 + KV work per member — far too slow to run
// inline in a webhook Stripe expects to ack quickly, or in a user-facing action. Offload
// it to the scheduler queue.
export async function enqueueTeamSessionsRefresh(teamId: string): Promise<void> {
  await env.SCHEDULER_QUEUE.send(createScheduledQueueMessage({
    type: SCHEDULED_JOB_TYPES.TEAM_SESSIONS_REFRESH,
    payload: { teamId },
    runAt: new Date(),
  }));
}

/**
 * One Web Push job for each alert. Not durable: the push sweep in `handleSchedulerCron` sends a
 * lost job again while the alert is unread and not pushed.
 */
export async function enqueueAdminAlertPushes({ alertIds }: { alertIds: readonly string[] }): Promise<void> {
  const runAt = new Date();
  // Whole seconds: the job writes it to `admin_alert.pushedAt`, a column of seconds, as its claim.
  const deliveryVersion = Math.floor(runAt.getTime() / 1000);

  await sendQueueBatches({
    messages: alertIds.map((alertId) => ({
      body: createScheduledQueueMessage({
        type: SCHEDULED_JOB_TYPES.ADMIN_ALERT_PUSH,
        payload: { alertId, deliveryVersion },
        runAt,
      }),
    })),
  });
}

/**
 * The notify job of one comment write. Not durable: a lost job loses only notifications, and the
 * comment is on the alert page.
 */
export async function enqueueAdminAlertCommentNotify({
  commentId,
  event,
  addedMentionIds = [],
}: {
  commentId: string;
  event: AdminAlertCommentEvent;
  addedMentionIds?: readonly string[];
}): Promise<void> {
  const runAt = new Date();

  await env.SCHEDULER_QUEUE.send(createScheduledQueueMessage({
    type: SCHEDULED_JOB_TYPES.ADMIN_ALERT_COMMENT_NOTIFY,
    payload: {
      commentId,
      event,
      addedMentionIds: [...addedMentionIds],
      deliveryVersion: Math.floor(runAt.getTime() / 1000),
    },
    runAt,
  }));
}

/**
 * One email job for each email, with no D1 row. A `dedupeKey` makes the email job skip a key that
 * it already sent. Call it only from `src/utils/email.tsx`.
 */
export async function enqueueEmailSends({ emails }: { emails: readonly QueuedEmailSend[] }): Promise<void> {
  const runAt = new Date();

  await sendQueueBatches({
    messages: emails.map(({ payload, dedupeKey }) => ({
      body: createScheduledQueueMessage({ type: SCHEDULED_JOB_TYPES.EMAIL_SEND, payload, runAt, dedupeKey }),
    })),
  });
}

// A ban must never be blocked by a Stripe network call, so a failed cancel is retried here
// instead of thrown. The handler is idempotent: re-cancelling an already-cancelled subscription
// is a no-op, and one Stripe no longer knows counts as done.
export async function enqueueBillingCancelSubscription({
  teamId,
  subscriptionId,
}: {
  teamId: string;
  subscriptionId: string;
}): Promise<void> {
  // Durable: nothing else asks for this cancel again, and a lost one keeps charging a banned user.
  await scheduleJob({
    queue: env.SCHEDULER_QUEUE,
    type: SCHEDULED_JOB_TYPES.BILLING_CANCEL_SUBSCRIPTION,
    dedupeKey: `billing-cancel:${subscriptionId}`,
    payload: { teamId, subscriptionId },
    runAt: new Date(),
    durable: true,
  });
}

// Durable: the withdrawal is recorded on Stripe, and nothing else ever finishes its cancel and refund.
// One key per run time: a second save must not replace the job that `eu_resume_at` names. Only that
// job continues (`resumeWithdrawal`), so there is still one chain per withdrawal.
export async function enqueueEuWithdrawalResume({
  teamId,
  subscriptionId,
  runAt,
}: {
  teamId: string;
  subscriptionId: string;
  runAt: Date;
}): Promise<void> {
  await scheduleJob({
    queue: env.SCHEDULER_QUEUE,
    type: SCHEDULED_JOB_TYPES.BILLING_EU_WITHDRAWAL_RESUME,
    dedupeKey: `eu-withdrawal-resume:${subscriptionId}:${runAt.toISOString()}`,
    payload: { teamId, subscriptionId },
    runAt,
    durable: true,
  });
}

// Fire-once by design: the job handler runs the purge without a warm and without this enqueue, so a
// delayed purge never schedules another one. The navigations and scopes ride on the first message.
export async function enqueueCmsRepurge({
  entries,
  entryChange,
  knownPagePathnames,
  navigationKeys,
  scopes,
  delaySeconds,
}: CmsRepurgeTarget & { delaySeconds: number }): Promise<void> {
  const runAt = new Date(Date.now() + delaySeconds * 1000);
  // A longer path cannot ride a message. The subtree prefix and the TTL still bound its copy.
  const pathnames = knownPagePathnames.filter(
    (pathname) => pathname.length <= CMS_REPURGE_PATHNAME_MAX_LENGTH,
  );
  const entryParts = chunk({ items: entries, size: CMS_REPURGE_ENTRIES_PER_MESSAGE });
  const pathnameParts = chunk({ items: pathnames, size: CMS_REPURGE_PATHNAMES_PER_MESSAGE });
  const messageCount = Math.max(1, entryParts.length, pathnameParts.length);
  const payloads = Array.from({ length: messageCount }, (__, index) => ({
    entries: entryParts[index] ?? [],
    entryChange,
    knownPagePathnames: pathnameParts[index] ?? [],
    ...(index === 0 ? { navigationKeys, scopes } : {}),
  }));

  await sendQueueBatches({
    messages: payloads.map((payload) => ({
      body: createScheduledQueueMessage({
        type: SCHEDULED_JOB_TYPES.CMS_REPURGE,
        payload,
        runAt,
      }),
      delaySeconds,
    })),
    size: CMS_REPURGE_MESSAGES_PER_SEND,
  });
}

// Every batch sender of this module uses this loop, so the cap of one `sendBatch` has one home.
async function sendQueueBatches({
  messages,
  size = QUEUE_MESSAGES_PER_SEND,
}: {
  messages: readonly QueueSendRequest[];
  size?: number;
}): Promise<void> {
  for (const batch of chunk({ items: messages, size })) {
    await env.SCHEDULER_QUEUE.sendBatch(batch);
  }
}

export interface QueuedEmailSend {
  payload: EmailSendJobPayload;
  /** Absent: the email job sends with no dedupe. */
  dedupeKey?: string;
}

interface QueueSendRequest {
  body: ScheduledQueueMessage;
  delaySeconds?: number;
}
