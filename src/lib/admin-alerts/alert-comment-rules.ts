// The rules of alert comments, with no I/O. `alert-comments.ts` writes the comments, and
// `src/lib/push/alert-comment-notify-job.ts` sends the notifications.

/** The most comments one alert can have. The insert checks it. */
export const ADMIN_ALERT_COMMENTS_PER_ALERT_MAX = 200;
/** The most users one comment can mention. */
export const ADMIN_ALERT_COMMENT_MENTIONS_MAX = 20;

// A long name must not push the alert title out of a notification.
const NOTIFICATION_NAME_MAX_LENGTH = 64;
const ELLIPSIS = "…";

/** What a notify job reports: a new comment, or an edit that added mentions. */
export const ADMIN_ALERT_COMMENT_EVENTS = {
  CREATED: "created",
  EDITED: "edited",
} as const;

/**
 * Who gets a notification about one comment: the mentioned users and the earlier commenters,
 * never the author. On an edit, the caller passes only the added mentions and no commenters.
 */
export function selectCommentRecipients({
  authorId,
  mentionedUserIds,
  previousCommenterIds,
}: {
  authorId: string;
  mentionedUserIds: readonly string[];
  previousCommenterIds: readonly string[];
}): CommentRecipient[] {
  const mentioned = new Set(mentionedUserIds);
  const userIds = new Set([...mentionedUserIds, ...previousCommenterIds]);

  userIds.delete(authorId);

  return Array.from(userIds, (userId) => ({ userId, mentioned: mentioned.has(userId) }));
}

/** The mentions that an edit added. Only these get a notification about the edit. */
export function selectAddedMentions({
  before,
  after,
}: {
  before: readonly string[];
  after: readonly string[];
}): string[] {
  const previous = new Set(before);

  return after.filter((userId) => !previous.has(userId));
}

/**
 * The mentions that a write must refuse: a new mention of a user who is not a live admin. A mention
 * that the comment already had stays, so an edit does not fail when a mentioned admin left.
 */
export function selectRefusedMentions({
  mentionedUserIds,
  keptUserIds = [],
  liveAdminIds,
}: {
  mentionedUserIds: readonly string[];
  keptUserIds?: readonly string[];
  liveAdminIds: ReadonlySet<string>;
}): string[] {
  const kept = new Set(keptUserIds);

  return mentionedUserIds.filter((userId) => !kept.has(userId) && !liveAdminIds.has(userId));
}

/** The one line of a comment push and email. It never holds the comment text. */
export function buildCommentNotificationText({
  authorName,
  alertTitle,
  mentioned,
}: {
  authorName: string;
  alertTitle: string;
  mentioned: boolean;
}): string {
  const name = authorName.length > NOTIFICATION_NAME_MAX_LENGTH
    ? `${authorName.slice(0, NOTIFICATION_NAME_MAX_LENGTH - ELLIPSIS.length)}${ELLIPSIS}`
    : authorName;

  return mentioned ? `${name} mentioned you on ${alertTitle}` : `${name} commented on ${alertTitle}`;
}

export type AdminAlertCommentEvent = typeof ADMIN_ALERT_COMMENT_EVENTS[keyof typeof ADMIN_ALERT_COMMENT_EVENTS];

export interface CommentRecipient {
  userId: string;
  mentioned: boolean;
}
