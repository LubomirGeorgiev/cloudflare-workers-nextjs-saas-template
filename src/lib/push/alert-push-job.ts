import "server-only";

import { and, desc, eq, gte, isNull, lte } from "drizzle-orm";

import { DAY_IN_MS } from "@/constants";
import { getDB } from "@/db";
import { adminAlertTable } from "@/db/schema";
import { ADMIN_ALERT_SEVERITIES } from "@/lib/admin-alerts/alert-kinds";
import { isLiveAdminUser } from "@/lib/admin/admin-principal";
import { hasAlertEmailOptIn, listAlertEmailRecipientIds } from "@/lib/push/alert-email-recipients";
import { DELIVERY_OUTCOMES, deliverPushes, selectDeliveryOutcome } from "@/lib/push/push-delivery";
import {
  buildAlertEmailDedupeKey,
  buildAlertPushPayload,
  PUSH_CHANNELS,
  shouldPushToDevice,
  shouldRetryAlertPush,
} from "@/lib/push/push-rules";
import { isWebPushConfigured } from "@/lib/push/web-push";
import { enqueueAdminAlertPushes, QUEUE_MESSAGES_PER_SEND } from "@/lib/scheduler/enqueue";
import { sendAdminAlertEmails } from "@/utils/email";
import { withSpan } from "@/utils/trace";

// The Web Push delivery of admin alerts. `recordAdminAlert` enqueues one `admin-alert.push` job for
// each new row or reopen. The cron sweep sends a job again for an alert that no job claimed.

// A younger occurrence can still have its first job in the queue. An older one is no longer news.
const SWEEP_MIN_AGE_MS = 2 * 60 * 1000;
const SWEEP_MAX_AGE_MS = DAY_IN_MS;

const PUSH_SPAN_NAME = "app.admin_alert.push";
const KIND_ATTRIBUTE = "app.admin_alert.kind";
const OUTCOME_ATTRIBUTE = "app.admin_alert.outcome";
const DEVICE_COUNT_ATTRIBUTE = "app.admin_alert.push.devices";
const EMAIL_COUNT_ATTRIBUTE = "app.admin_alert.push.emails";
const RETRY_MESSAGE = "Admin alert push failed on every device";

const PUSH_OUTCOME = {
  SKIPPED_GONE: "skipped_gone",
  SKIPPED_READ: "skipped_read",
  SKIPPED_PUSHED: "skipped_pushed",
  ...DELIVERY_OUTCOMES,
  RETRY: "retry",
} as const;

/**
 * Claims the occurrence, sends it to the devices of the live admins, and queues an error alert by
 * email to each live admin who opted in. Throws to retry when every device send failed for a
 * transient reason. A retry sends the pushes again, and the email job skips an email it sent.
 */
export async function processAdminAlertPushJob({
  alertId,
  deliveryVersion,
  attempts,
}: {
  alertId: string;
  /** The enqueue time in whole seconds. The job writes it to `pushedAt` as its claim. */
  deliveryVersion: number;
  /** The queue attempt of this run, from 1. */
  attempts: number;
}): Promise<void> {
  await withSpan({
    name: PUSH_SPAN_NAME,
    run: async (span) => {
      const alert = await getDB().query.adminAlertTable.findFirst({
        where: { id: alertId },
        columns: { id: true, kind: true, severity: true, details: true, readAt: true, pushedAt: true },
      });

      if (!alert) {
        span.setAttribute(OUTCOME_ATTRIBUTE, PUSH_OUTCOME.SKIPPED_GONE);
        return;
      }

      span.setAttribute(KIND_ATTRIBUTE, alert.kind);

      if (alert.readAt) {
        span.setAttribute(OUTCOME_ATTRIBUTE, PUSH_OUTCOME.SKIPPED_READ);
        return;
      }

      if (!(await claimAlertDelivery({ alert, deliveryVersion, attempts }))) {
        span.setAttribute(OUTCOME_ATTRIBUTE, PUSH_OUTCOME.SKIPPED_PUSHED);
        return;
      }

      // The email does not depend on push: it goes out also when push is off.
      const [devices, emailRecipientIds] = await Promise.all([
        isWebPushConfigured() ? loadLiveAdminDevices() : [],
        alert.severity === ADMIN_ALERT_SEVERITIES.ERROR ? listAlertEmailRecipientIds() : [],
      ]);
      const targets = devices.filter((device) => shouldPushToDevice({ alert, device }));
      const payload = buildAlertPushPayload({ alert });
      const sends = await deliverPushes({
        targets: targets.map((device) => ({ device, payload })),
        kind: alert.kind,
      });

      span.setAttribute(DEVICE_COUNT_ATTRIBUTE, targets.length);
      span.setAttribute(EMAIL_COUNT_ATTRIBUTE, emailRecipientIds.length);

      // Before the retry rule, so the email goes out also when every device send fails. A failed
      // enqueue throws, and the retry sends the pushes again. The tag collapses them.
      await sendAdminAlertEmails({
        alertId: alert.id,
        recipients: emailRecipientIds.map((userId) => ({
          userId,
          dedupeKey: buildAlertEmailDedupeKey({ alertId: alert.id, deliveryVersion, userId }),
        })),
        title: payload.title,
        summary: payload.body,
      });

      if (shouldRetryAlertPush({ sends })) {
        span.setAttribute(OUTCOME_ATTRIBUTE, PUSH_OUTCOME.RETRY);
        throw new Error(RETRY_MESSAGE);
      }

      span.setAttribute(OUTCOME_ATTRIBUTE, selectDeliveryOutcome(sends));
    },
  });
}

/**
 * Enqueues push jobs for unread alerts that no job claimed, seen in the last 24 hours, and first
 * seen at least 2 minutes ago. One bounded `sendBatch`. A job that claims a row removes it.
 */
export async function runAdminAlertPushSweep({ now }: { now: Date }): Promise<void> {
  if (!isWebPushConfigured() && !(await hasAlertEmailOptIn())) {
    return;
  }

  const due = await getDB()
    .select({ id: adminAlertTable.id })
    .from(adminAlertTable)
    .where(and(
      isNull(adminAlertTable.readAt),
      isNull(adminAlertTable.pushedAt),
      gte(adminAlertTable.lastSeenAt, new Date(now.getTime() - SWEEP_MAX_AGE_MS)),
      // Not `lastSeenAt`: frequent repeats keep it young, and a lost job would never come back.
      // A reopen has an old `firstSeenAt`, so its job can run twice. The claim stops the second one.
      lte(adminAlertTable.firstSeenAt, new Date(now.getTime() - SWEEP_MIN_AGE_MS)),
    ))
    .orderBy(desc(adminAlertTable.lastSeenAt))
    .limit(QUEUE_MESSAGES_PER_SEND);

  if (due.length > 0) {
    await enqueueAdminAlertPushes({ alertIds: due.map(({ id }) => id) });
  }
}

/**
 * One conditional update, so one job delivers each occurrence. The first attempt claims a null
 * `pushedAt`. A retry continues only its own claim: a null value then means a reopen or a first
 * attempt that failed before its claim, and the reopen job or the sweep sends that one.
 */
async function claimAlertDelivery({
  alert,
  deliveryVersion,
  attempts,
}: {
  alert: { id: string; pushedAt: Date | null };
  deliveryVersion: number;
  attempts: number;
}): Promise<boolean> {
  const claim = new Date(deliveryVersion * 1000);

  if (attempts > 1) {
    return alert.pushedAt?.getTime() === claim.getTime();
  }

  const claimed = await getDB()
    .update(adminAlertTable)
    .set({ pushedAt: claim })
    .where(and(eq(adminAlertTable.id, alert.id), isNull(adminAlertTable.readAt), isNull(adminAlertTable.pushedAt)))
    .returning({ id: adminAlertTable.id });

  return claimed.length > 0;
}

// One query for the admin devices, their settings, and the role of their owners. A demoted or
// banned admin gets nothing.
async function loadLiveAdminDevices() {
  const rows = await getDB().query.pushSubscriptionTable.findMany({
    where: { channel: PUSH_CHANNELS.ADMIN },
    columns: { id: true, endpoint: true, p256dh: true, auth: true },
    with: {
      adminSettings: {
        columns: { severityLevel: true, internalEnabled: true, externalEnabled: true, disabledKinds: true },
      },
      user: { columns: { role: true, bannedAt: true } },
    },
  });

  return rows.flatMap(({ adminSettings, user, ...device }) => adminSettings && isLiveAdminUser(user)
    ? [{ ...device, ...adminSettings }]
    : []);
}
