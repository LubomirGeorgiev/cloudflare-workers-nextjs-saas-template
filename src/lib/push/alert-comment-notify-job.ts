import "server-only";

import { and, eq, lte, ne } from "drizzle-orm";

import { getDB } from "@/db";
import { adminAlertCommentTable } from "@/db/schema";
import {
  ADMIN_ALERT_COMMENT_EVENTS,
  ADMIN_ALERT_COMMENTS_PER_ALERT_MAX,
  buildCommentNotificationText,
  selectCommentRecipients,
  type AdminAlertCommentEvent,
  type CommentRecipient,
} from "@/lib/admin-alerts/alert-comment-rules";
import { formatAdminDisplayName } from "@/lib/admin-alerts/alert-mentions";
import { selectAlertTitle } from "@/lib/admin-alerts/alert-rules";
import { isLiveAdminUser } from "@/lib/admin/admin-principal";
import { hasCommentEmailOptIn } from "@/lib/push/alert-email-recipients";
import { DELIVERY_OUTCOMES, deliverPushes, selectDeliveryOutcome, type PushTarget } from "@/lib/push/push-delivery";
import {
  buildCommentEmailDedupeKey,
  buildCommentPushPayload,
  PUSH_CHANNELS,
  shouldPushCommentToDevice,
  shouldRetryAlertPush,
} from "@/lib/push/push-rules";
import { isWebPushConfigured } from "@/lib/push/web-push";
import { chunk } from "@/utils/chunk";
import { sendAdminAlertCommentEmails } from "@/utils/email";
import { mapInBatches } from "@/utils/map-in-batches";
import { withSpan } from "@/utils/trace";

// The notifications about one alert comment. The comment write enqueues one
// `admin-alert-comment.notify` job. The job reads the comment and the recipients at send time, so a
// demotion, a ban, or a switch that is off stops a notification that is still in the queue.

// D1 caps bound parameters at 100 per statement, and one user id costs one.
const USER_ID_CHUNK_SIZE = 50;
const USER_READ_CONCURRENCY = 4;

const NOTIFY_SPAN_NAME = "app.admin_alert_comment.notify";
const EVENT_ATTRIBUTE = "app.admin_alert_comment.event";
const OUTCOME_ATTRIBUTE = "app.admin_alert_comment.outcome";
const RECIPIENT_COUNT_ATTRIBUTE = "app.admin_alert_comment.recipients";
const DEVICE_COUNT_ATTRIBUTE = "app.admin_alert_comment.devices";
const EMAIL_COUNT_ATTRIBUTE = "app.admin_alert_comment.emails";
const RETRY_MESSAGE = "Admin alert comment push failed on every device";

const NOTIFY_OUTCOME = {
  SKIPPED_GONE: "skipped_gone",
  NO_RECIPIENTS: "no_recipients",
  ...DELIVERY_OUTCOMES,
  RETRY: "retry",
} as const;

/**
 * Sends a push to each device of each recipient where the comment switch is on, and queues an
 * email for each recipient who opted in. The severity settings of a device do not apply. Throws to
 * retry only when every device send failed for a transient reason. The email dedupe key and the
 * push tag stop a second notification on the retry.
 */
export async function processAdminAlertCommentNotifyJob({
  commentId,
  event,
  addedMentionIds,
  deliveryVersion,
}: {
  commentId: string;
  event: AdminAlertCommentEvent;
  /** For an edit: the mentions that the edit added. */
  addedMentionIds: readonly string[];
  /** The enqueue time in whole seconds. The email dedupe key holds it. */
  deliveryVersion: number;
}): Promise<void> {
  await withSpan({
    name: NOTIFY_SPAN_NAME,
    run: async (span) => {
      span.setAttribute(EVENT_ATTRIBUTE, event);

      const db = getDB();
      const comment = await db.query.adminAlertCommentTable.findFirst({
        where: { id: commentId },
        columns: { id: true, alertId: true, userId: true, mentionedUserIds: true, createdAt: true },
        with: { user: { columns: { firstName: true, lastName: true, email: true } } },
      });
      const [alert, previousCommenterIds] = comment
        ? await Promise.all([
          db.query.adminAlertTable.findFirst({ where: { id: comment.alertId }, columns: { id: true, kind: true } }),
          event === ADMIN_ALERT_COMMENT_EVENTS.CREATED ? listPreviousCommenterIds(comment) : [],
        ])
        : [undefined, []];

      // A delete of the comment, or a purge of the alert, before the job ran.
      if (!comment || !alert) {
        span.setAttribute(OUTCOME_ATTRIBUTE, NOTIFY_OUTCOME.SKIPPED_GONE);
        return;
      }

      const recipients = selectCommentRecipients({
        authorId: comment.userId,
        // An edit notifies only the added mentions that the comment still has.
        mentionedUserIds: event === ADMIN_ALERT_COMMENT_EVENTS.CREATED
          ? comment.mentionedUserIds
          : addedMentionIds.filter((userId) => comment.mentionedUserIds.includes(userId)),
        previousCommenterIds,
      });
      const users = recipients.length > 0 ? await loadLiveAdminRecipients(recipients) : new Map();
      const { targets, emails } = selectCommentDeliveries({
        recipients,
        users,
        alertId: alert.id,
        commentId: comment.id,
        deliveryVersion,
        authorName: formatAdminDisplayName(comment.user),
        alertTitle: selectAlertTitle(alert.kind),
        pushConfigured: isWebPushConfigured(),
      });

      span.setAttribute(RECIPIENT_COUNT_ATTRIBUTE, users.size);
      span.setAttribute(DEVICE_COUNT_ATTRIBUTE, targets.length);
      span.setAttribute(EMAIL_COUNT_ATTRIBUTE, emails.length);

      if (users.size === 0) {
        span.setAttribute(OUTCOME_ATTRIBUTE, NOTIFY_OUTCOME.NO_RECIPIENTS);
        return;
      }

      const sends = await deliverPushes({ targets, kind: alert.kind });

      // Before the retry rule, as in the alert push job: the email does not wait for a device.
      await sendAdminAlertCommentEmails({ alertId: alert.id, recipients: emails });

      if (shouldRetryAlertPush({ sends })) {
        span.setAttribute(OUTCOME_ATTRIBUTE, NOTIFY_OUTCOME.RETRY);
        throw new Error(RETRY_MESSAGE);
      }

      span.setAttribute(OUTCOME_ATTRIBUTE, selectDeliveryOutcome(sends));
    },
  });
}

// The authors of the other comments on the alert, up to the time of this comment. A comment in the
// same second counts too: the column holds whole seconds.
async function listPreviousCommenterIds(comment: {
  id: string;
  alertId: string;
  createdAt: Date;
}): Promise<string[]> {
  const rows = await getDB()
    .selectDistinct({ userId: adminAlertCommentTable.userId })
    .from(adminAlertCommentTable)
    .where(and(
      eq(adminAlertCommentTable.alertId, comment.alertId),
      ne(adminAlertCommentTable.id, comment.id),
      lte(adminAlertCommentTable.createdAt, comment.createdAt),
    ))
    .limit(ADMIN_ALERT_COMMENTS_PER_ALERT_MAX);

  return rows.map(({ userId }) => userId);
}

// One query for each chunk: the role, the devices, and the email choice. A former admin gets nothing.
async function loadLiveAdminRecipients(recipients: readonly CommentRecipient[]): Promise<Map<string, RecipientUser>> {
  const rows = await mapInBatches({
    items: chunk({ items: recipients.map(({ userId }) => userId), size: USER_ID_CHUNK_SIZE }),
    batchSize: USER_READ_CONCURRENCY,
    fn: (userIds) => getDB().query.userTable.findMany({
      where: { id: { in: userIds } },
      columns: { id: true, email: true, role: true, bannedAt: true },
      with: {
        pushSubscriptions: {
          where: { channel: PUSH_CHANNELS.ADMIN },
          columns: { id: true, endpoint: true, p256dh: true, auth: true },
          with: { adminSettings: { columns: { commentsEnabled: true } } },
        },
        adminNotificationPreference: { columns: { emailCommentsEnabled: true } },
      },
    }),
  });

  return new Map(rows.flat().filter(isLiveAdminUser).map((user) => [user.id, user]));
}

// The decision for each recipient: the devices with the comment switch on, and the email opt-in.
function selectCommentDeliveries({
  recipients,
  users,
  alertId,
  commentId,
  deliveryVersion,
  authorName,
  alertTitle,
  pushConfigured,
}: {
  recipients: readonly CommentRecipient[];
  users: ReadonlyMap<string, RecipientUser>;
  alertId: string;
  commentId: string;
  deliveryVersion: number;
  authorName: string;
  alertTitle: string;
  pushConfigured: boolean;
}): { targets: PushTarget[]; emails: { userId: string; dedupeKey: string; summary: string }[] } {
  const targets: PushTarget[] = [];
  const emails: { userId: string; dedupeKey: string; summary: string }[] = [];

  for (const { userId, mentioned } of recipients) {
    const user = users.get(userId);

    if (!user) {
      continue;
    }

    const text = buildCommentNotificationText({ authorName, alertTitle, mentioned });

    if (pushConfigured) {
      const payload = buildCommentPushPayload({ alertId, commentId, text });

      targets.push(...user.pushSubscriptions.flatMap(({ adminSettings, ...device }) =>
        adminSettings && shouldPushCommentToDevice(adminSettings) ? [{ device, payload }] : []));
    }

    if (user.email && hasCommentEmailOptIn(user.adminNotificationPreference)) {
      emails.push({ userId, dedupeKey: buildCommentEmailDedupeKey({ commentId, deliveryVersion, userId }), summary: text });
    }
  }

  return { targets, emails };
}

interface RecipientUser {
  id: string;
  email: string | null;
  role: string;
  bannedAt: Date | null;
  pushSubscriptions: (PushTarget["device"] & { adminSettings: { commentsEnabled: boolean | null } | null })[];
  adminNotificationPreference: { emailCommentsEnabled: boolean | null } | null;
}
