"use client";

import { useAction } from "next-safe-action/hooks";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";

import { ConfirmDestructiveDialog } from "@/components/confirm-destructive-dialog";
import { Button } from "@/components/ui/button";
import type { MentionableAdmin } from "@/lib/admin-alerts/alert-comments";

import { deleteAdminAlertCommentAction } from "../../../_actions/admin-alert-comment-actions";
import { CommentComposer } from "./comment-composer";

/**
 * The body of a comment of the current admin, with Edit and Delete. `children` is the rendered
 * body. The server checks the author again, so these controls are only a convenience.
 */
export function OwnComment({
  alertId,
  comment,
  admins,
  children,
}: {
  alertId: string;
  comment: { id: string; body: string };
  admins: readonly MentionableAdmin[];
  children: ReactNode;
}) {
  const router = useRouter();
  const [isEditing, setIsEditing] = useState(false);
  const { executeAsync: deleteComment } = useAction(deleteAdminAlertCommentAction, {
    onSuccess: () => {
      toast.success("Comment deleted.");
      router.refresh();
    },
    onError: ({ error }) => {
      toast.error(error.serverError?.message || "Could not delete the comment.");
    },
  });

  if (isEditing) {
    return (
      <CommentComposer alertId={alertId} admins={admins} comment={comment} onDone={() => setIsEditing(false)} />
    );
  }

  return (
    <>
      {children}
      <div className="flex gap-1">
        <Button type="button" size="sm" variant="ghost" onClick={() => setIsEditing(true)}>
          Edit
        </Button>
        <ConfirmDestructiveDialog
          trigger={
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="text-destructive hover:bg-destructive/10 hover:text-destructive"
            />
          }
          triggerLabel="Delete"
          title="Delete this comment?"
          description="The comment is removed for good. You cannot undo this."
          confirmLabel="Delete comment"
          pendingLabel="Deleting…"
          onConfirm={() => deleteComment({ alertId, commentId: comment.id })}
        />
      </div>
    </>
  );
}
