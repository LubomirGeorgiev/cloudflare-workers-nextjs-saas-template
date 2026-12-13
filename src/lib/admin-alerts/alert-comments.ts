import "server-only";

import { and, asc, count, eq, lt, type SQL } from "drizzle-orm";
import { cache } from "react";

import { ROLES_ENUM } from "@/app/enums";
import { getDB } from "@/db";
import { adminAlertCommentTable, adminAlertTable, userTable } from "@/db/schema";
import { ActionError } from "@/lib/action-error";
import {
  ADMIN_ALERT_COMMENT_EVENTS,
  ADMIN_ALERT_COMMENT_MENTIONS_MAX,
  ADMIN_ALERT_COMMENTS_PER_ALERT_MAX,
  selectAddedMentions,
  selectRefusedMentions,
  type AdminAlertCommentEvent,
} from "@/lib/admin-alerts/alert-comment-rules";
import {
  formatAdminDisplayName,
  formatMentionToken,
  parseMentionedUserIds,
  type CommentMention,
} from "@/lib/admin-alerts/alert-mentions";
import { isLiveAdminUser } from "@/lib/admin/admin-principal";
import { insertSelectValue } from "@/utils/insert-select-value";
import { getInitials } from "@/utils/name-initials";

// The comments of staff on an alert. Any live admin can add a comment. Only the author can edit or
// delete it. The callers check the live admin role: `requireAdmin` and `assertAdminPrincipal`.

// Staff is small. The cap only bounds one read of the composer list.
const MENTIONABLE_ADMINS_MAX = 500;
const NOTIFY_ENQUEUE_FAILED_EVENT = "admin_alert_comment_notify_enqueue_failed";

const ALERT_NOT_FOUND_DETAIL = "No alert exists with that id.";
const COMMENT_NOT_FOUND_DETAIL = "No comment with that id exists on this alert.";
const NOT_AUTHOR_DETAIL = "You can edit or delete only your own comments.";
const COMMENT_CAP_DETAIL =
  `This alert has ${ADMIN_ALERT_COMMENTS_PER_ALERT_MAX} comments, the most it can have. Delete a comment first.`;
const MENTION_CAP_DETAIL = `A comment can mention at most ${ADMIN_ALERT_COMMENT_MENTIONS_MAX} admins.`;

const commentColumns = {
  id: adminAlertCommentTable.id,
  alertId: adminAlertCommentTable.alertId,
  userId: adminAlertCommentTable.userId,
  body: adminAlertCommentTable.body,
  mentionedUserIds: adminAlertCommentTable.mentionedUserIds,
  createdAt: adminAlertCommentTable.createdAt,
  editedAt: adminAlertCommentTable.editedAt,
};

/** The live admins that a comment can mention, by name. The composer and the write use this list. */
export const listMentionableAdmins = cache(async (): Promise<MentionableAdmin[]> => {
  const rows = await getDB()
    .select({
      id: userTable.id,
      firstName: userTable.firstName,
      lastName: userTable.lastName,
      email: userTable.email,
      role: userTable.role,
      bannedAt: userTable.bannedAt,
    })
    .from(userTable)
    .where(eq(userTable.role, ROLES_ENUM.ADMIN))
    .limit(MENTIONABLE_ADMINS_MAX);

  return rows
    .filter(isLiveAdminUser)
    .map((row) => {
      const name = formatAdminDisplayName(row);

      return { id: row.id, name, email: row.email, initials: getInitials(name) };
    })
    .toSorted((left, right) => left.name.localeCompare(right.name));
});

/** The comments of one alert, oldest first. An unknown alert has none. */
export async function listAdminAlertComments({ alertId }: { alertId: string }): Promise<AdminAlertCommentView[]> {
  const [comments, admins] = await Promise.all([
    readCommentViews(eq(adminAlertCommentTable.alertId, alertId)),
    listMentionableAdmins(),
  ]);

  return comments.map((comment) => withMentions({ comment, admins }));
}

/**
 * Adds a comment of `authorId`. The insert checks that the alert exists and is below the comment
 * cap, so two writes at the same time cannot both pass it. Then it enqueues the notifications.
 */
export async function addAdminAlertComment({
  alertId,
  authorId,
  body,
  now = new Date(),
}: {
  alertId: string;
  authorId: string;
  body: string;
  now?: Date;
}): Promise<AdminAlertCommentView> {
  const mentionedUserIds = parseMentionedUserIds(body);
  const admins = await listMentionableAdmins();

  assertMentionsAllowed({ mentionedUserIds, admins });

  const db = getDB();
  const commentCount = db
    .select({ total: count() })
    .from(adminAlertCommentTable)
    .where(eq(adminAlertCommentTable.alertId, alertId));
  const [inserted] = await db
    .insert(adminAlertCommentTable)
    .select(db
      .select({
        id: insertSelectValue({ column: adminAlertCommentTable.id, value: adminAlertCommentTable.id.defaultFn?.() }),
        createdAt: insertSelectValue({ column: adminAlertCommentTable.createdAt, value: now }),
        updatedAt: insertSelectValue({ column: adminAlertCommentTable.updatedAt, value: now }),
        updateCounter: insertSelectValue({ column: adminAlertCommentTable.updateCounter, value: 0 }),
        alertId: insertSelectValue({ column: adminAlertCommentTable.alertId, value: alertId }),
        userId: insertSelectValue({ column: adminAlertCommentTable.userId, value: authorId }),
        body: insertSelectValue({ column: adminAlertCommentTable.body, value: body }),
        mentionedUserIds: insertSelectValue({ column: adminAlertCommentTable.mentionedUserIds, value: mentionedUserIds }),
      })
      .from(adminAlertTable)
      .where(and(eq(adminAlertTable.id, alertId), lt(commentCount, ADMIN_ALERT_COMMENTS_PER_ALERT_MAX))))
    .returning({ id: adminAlertCommentTable.id });

  if (!inserted) {
    throw await refusedInsertError(alertId);
  }

  await enqueueCommentNotify({ commentId: inserted.id, event: ADMIN_ALERT_COMMENT_EVENTS.CREATED });

  return readOneCommentView({ commentId: inserted.id, admins });
}

/**
 * Changes the body of an own comment and sets `editedAt`. Only the mentions that the edit added get
 * a notification. A body with no change writes nothing.
 */
export async function editAdminAlertComment({
  alertId,
  commentId,
  authorId,
  body,
  now = new Date(),
}: {
  alertId: string;
  commentId: string;
  authorId: string;
  body: string;
  now?: Date;
}): Promise<AdminAlertCommentView> {
  const [existing, admins] = await Promise.all([
    loadOwnComment({ alertId, commentId, authorId }),
    listMentionableAdmins(),
  ]);

  if (existing.body === body) {
    return readOneCommentView({ commentId, admins });
  }

  const mentionedUserIds = parseMentionedUserIds(body);
  const addedMentionIds = selectAddedMentions({ before: existing.mentionedUserIds, after: mentionedUserIds });

  assertMentionsAllowed({ mentionedUserIds, keptUserIds: existing.mentionedUserIds, admins });

  const updated = await getDB()
    .update(adminAlertCommentTable)
    .set({ body, mentionedUserIds, editedAt: now, updatedAt: now })
    .where(ownComment({ alertId, commentId, authorId }))
    .returning({ id: adminAlertCommentTable.id });

  // A delete in another tab between the read and the update.
  if (updated.length === 0) {
    throw new ActionError("NOT_FOUND", COMMENT_NOT_FOUND_DETAIL);
  }

  if (addedMentionIds.length > 0) {
    await enqueueCommentNotify({ commentId, event: ADMIN_ALERT_COMMENT_EVENTS.EDITED, addedMentionIds });
  }

  return readOneCommentView({ commentId, admins });
}

/** Deletes an own comment. The delete is final: no row stays. */
export async function deleteAdminAlertComment({
  alertId,
  commentId,
  authorId,
}: {
  alertId: string;
  commentId: string;
  authorId: string;
}): Promise<void> {
  await loadOwnComment({ alertId, commentId, authorId });

  const deleted = await getDB()
    .delete(adminAlertCommentTable)
    .where(ownComment({ alertId, commentId, authorId }))
    .returning({ id: adminAlertCommentTable.id });

  if (deleted.length === 0) {
    throw new ActionError("NOT_FOUND", COMMENT_NOT_FOUND_DETAIL);
  }
}

// The comment must be on the alert of the path, so a wrong pair is a 404 and not a 403.
async function loadOwnComment({
  alertId,
  commentId,
  authorId,
}: {
  alertId: string;
  commentId: string;
  authorId: string;
}): Promise<{ body: string; mentionedUserIds: string[] }> {
  const [comment] = await getDB()
    .select({
      userId: adminAlertCommentTable.userId,
      body: adminAlertCommentTable.body,
      mentionedUserIds: adminAlertCommentTable.mentionedUserIds,
    })
    .from(adminAlertCommentTable)
    .where(and(eq(adminAlertCommentTable.id, commentId), eq(adminAlertCommentTable.alertId, alertId)))
    .limit(1);

  if (!comment) {
    throw new ActionError("NOT_FOUND", COMMENT_NOT_FOUND_DETAIL);
  }

  if (comment.userId !== authorId) {
    throw new ActionError("FORBIDDEN", NOT_AUTHOR_DETAIL);
  }

  return comment;
}

function ownComment({
  alertId,
  commentId,
  authorId,
}: {
  alertId: string;
  commentId: string;
  authorId: string;
}): SQL | undefined {
  return and(
    eq(adminAlertCommentTable.id, commentId),
    eq(adminAlertCommentTable.alertId, alertId),
    eq(adminAlertCommentTable.userId, authorId),
  );
}

function assertMentionsAllowed({
  mentionedUserIds,
  keptUserIds,
  admins,
}: {
  mentionedUserIds: readonly string[];
  keptUserIds?: readonly string[];
  admins: readonly MentionableAdmin[];
}): void {
  if (mentionedUserIds.length > ADMIN_ALERT_COMMENT_MENTIONS_MAX) {
    throw new ActionError("BAD_REQUEST", MENTION_CAP_DETAIL);
  }

  const refused = selectRefusedMentions({
    mentionedUserIds,
    keptUserIds,
    liveAdminIds: new Set(admins.map(({ id }) => id)),
  });

  if (refused.length > 0) {
    throw new ActionError(
      "BAD_REQUEST",
      `Only a live admin can be mentioned. Remove these mentions: ${refused.map(formatMentionToken).join(", ")}.`,
    );
  }
}

// The insert wrote nothing: the alert is gone, or it is at the cap.
async function refusedInsertError(alertId: string): Promise<ActionError> {
  const [alert] = await getDB()
    .select({ id: adminAlertTable.id })
    .from(adminAlertTable)
    .where(eq(adminAlertTable.id, alertId))
    .limit(1);

  return alert
    ? new ActionError("CONFLICT", COMMENT_CAP_DETAIL)
    : new ActionError("NOT_FOUND", ALERT_NOT_FOUND_DETAIL);
}

async function readOneCommentView({
  commentId,
  admins,
}: {
  commentId: string;
  admins: readonly MentionableAdmin[];
}): Promise<AdminAlertCommentView> {
  const [comment] = await readCommentViews(eq(adminAlertCommentTable.id, commentId));

  if (!comment) {
    throw new ActionError("NOT_FOUND", COMMENT_NOT_FOUND_DETAIL);
  }

  return withMentions({ comment, admins });
}

// The author can be a former admin. The comment keeps the name.
async function readCommentViews(where: SQL): Promise<Omit<AdminAlertCommentView, "mentions">[]> {
  const rows = await getDB()
    .select({
      comment: commentColumns,
      author: { firstName: userTable.firstName, lastName: userTable.lastName, email: userTable.email },
    })
    .from(adminAlertCommentTable)
    .innerJoin(userTable, eq(userTable.id, adminAlertCommentTable.userId))
    .where(where)
    .orderBy(asc(adminAlertCommentTable.createdAt), asc(adminAlertCommentTable.id))
    .limit(ADMIN_ALERT_COMMENTS_PER_ALERT_MAX);

  return rows.map(({ comment: { userId, ...comment }, author }) => ({
    ...comment,
    author: { id: userId, name: formatAdminDisplayName(author) },
  }));
}

// Only the live admins among the tokens. The render shows the other tokens as plain text.
function withMentions({
  comment,
  admins,
}: {
  comment: Omit<AdminAlertCommentView, "mentions">;
  admins: readonly MentionableAdmin[];
}): AdminAlertCommentView {
  const names = new Map(admins.map(({ id, name }) => [id, name]));

  return {
    ...comment,
    mentions: comment.mentionedUserIds.flatMap((userId) => {
      const name = names.get(userId);

      return name === undefined ? [] : [{ userId, name }];
    }),
  };
}

// A post-commit effect: the comment is stored, so a failed send must not fail the write. A lost job
// loses only notifications. The import is lazy, as in `record-admin-alert.ts`.
async function enqueueCommentNotify({
  commentId,
  event,
  addedMentionIds,
}: {
  commentId: string;
  event: AdminAlertCommentEvent;
  addedMentionIds?: readonly string[];
}): Promise<void> {
  try {
    const { enqueueAdminAlertCommentNotify } = await import("@/lib/scheduler/enqueue");

    await enqueueAdminAlertCommentNotify({ commentId, event, addedMentionIds });
  } catch (error) {
    console.error(JSON.stringify({
      event: NOTIFY_ENQUEUE_FAILED_EVENT,
      provider: "queue",
      operation: "send",
      commentEvent: event,
      errorName: error instanceof Error ? error.name : "unknown",
    }));
  }
}

export interface MentionableAdmin {
  id: string;
  name: string;
  email: string | null;
  initials: string;
}

export interface AdminAlertCommentView {
  id: string;
  alertId: string;
  body: string;
  author: { id: string; name: string };
  /** The user ids of all mention tokens in `body`. */
  mentionedUserIds: string[];
  /** The live admins among `mentionedUserIds`, with their current names. */
  mentions: CommentMention[];
  createdAt: Date;
  /** Null when the author did not edit the comment. */
  editedAt: Date | null;
}
