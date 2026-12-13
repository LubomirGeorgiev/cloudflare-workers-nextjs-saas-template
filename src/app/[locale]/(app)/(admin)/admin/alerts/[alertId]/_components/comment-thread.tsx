import { MessageSquare } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { DEFAULT_LOCALE } from "@/i18n/config";
import { ADMIN_ALERT_COMMENTS_PER_ALERT_MAX } from "@/lib/admin-alerts/alert-comment-rules";
import type { AdminAlertCommentView, MentionableAdmin } from "@/lib/admin-alerts/alert-comments";
import { formatDateTime } from "@/utils/format-date";
import { getInitials } from "@/utils/name-initials";

import { RelativeDateCell } from "../../../_components/relative-date-cell";
import { CommentBody } from "./comment-body";
import { CommentComposer } from "./comment-composer";
import { OwnComment } from "./own-comment";

const HEADING_ID = "alert-comments-heading";

/** The comments of staff on one alert, oldest first, and the composer. */
export function CommentThread({
  alertId,
  comments,
  admins,
  currentUserId,
}: {
  alertId: string;
  comments: AdminAlertCommentView[];
  admins: MentionableAdmin[];
  currentUserId: string;
}) {
  const isAtCap = comments.length >= ADMIN_ALERT_COMMENTS_PER_ALERT_MAX;

  return (
    <section aria-labelledby={HEADING_ID} className="flex flex-col gap-4">
      <h2 id={HEADING_ID} className="text-lg font-semibold">
        Comments <span className="text-sm font-normal text-muted-foreground">({comments.length})</span>
      </h2>
      {comments.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-md border border-dashed px-6 py-8 text-center">
          <MessageSquare className="size-6 text-muted-foreground" aria-hidden />
          <p className="text-sm text-muted-foreground">
            No comments yet. Add a note for the team, or mention an admin with @.
          </p>
        </div>
      ) : (
        <ol className="flex flex-col gap-3">
          {comments.map((comment) => (
            <CommentItem
              key={comment.id}
              comment={comment}
              admins={admins}
              isOwn={comment.author.id === currentUserId}
            />
          ))}
        </ol>
      )}
      {isAtCap ? (
        <p className="rounded-md border px-4 py-3 text-sm text-muted-foreground">
          This alert has {ADMIN_ALERT_COMMENTS_PER_ALERT_MAX} comments, the most it can have. Delete a
          comment to add a new one.
        </p>
      ) : (
        <div className="rounded-lg border p-4">
          <CommentComposer alertId={alertId} admins={admins} />
        </div>
      )}
    </section>
  );
}

function CommentItem({
  comment,
  admins,
  isOwn,
}: {
  comment: AdminAlertCommentView;
  admins: MentionableAdmin[];
  isOwn: boolean;
}) {
  const body = <CommentBody body={comment.body} mentions={comment.mentions} />;

  return (
    <li className="flex flex-col gap-2 rounded-lg border p-4">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span
          aria-hidden
          className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium"
        >
          {getInitials(comment.author.name)}
        </span>
        <span className="font-medium">{comment.author.name}</span>
        {isOwn ? <Badge variant="secondary">You</Badge> : null}
        <span className="text-xs text-muted-foreground">
          <RelativeDateCell value={comment.createdAt} />
        </span>
        {comment.editedAt ? (
          <span
            className="text-xs text-muted-foreground"
            title={`Edited ${formatDateTime(comment.editedAt, DEFAULT_LOCALE)}`}
          >
            (edited)
          </span>
        ) : null}
      </div>
      {isOwn ? (
        <OwnComment alertId={comment.alertId} comment={{ id: comment.id, body: comment.body }} admins={admins}>
          {body}
        </OwnComment>
      ) : body}
    </li>
  );
}
