"use client";

import { valibotResolver } from "@hookform/resolvers/valibot";
import { useAction } from "next-safe-action/hooks";
import { useRouter } from "next/navigation";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { ADMIN_ALERT_COMMENT_BODY_MAX_LENGTH } from "@/constants";
import { ADMIN_ALERT_COMMENT_MENTIONS_MAX } from "@/lib/admin-alerts/alert-comment-rules";
import type { MentionableAdmin } from "@/lib/admin-alerts/alert-comments";
import { cn } from "@/lib/utils";
import { addAdminAlertCommentSchema, type AddAdminAlertCommentSchema } from "@/schemas/admin-alert-comments.schema";

import {
  addAdminAlertCommentAction,
  editAdminAlertCommentAction,
} from "../../../_actions/admin-alert-comment-actions";
import { CommentBody } from "./comment-body";
import { selectCommentDraft, type CommentDraft } from "./composer-rules";
import { MentionTextarea } from "./mention-textarea";

/** Adds a comment, or edits `comment` when it is set. The thread reloads after a save. */
export function CommentComposer({
  alertId,
  admins,
  comment,
  onDone,
}: {
  alertId: string;
  admins: readonly MentionableAdmin[];
  comment?: { id: string; body: string };
  onDone?: () => void;
}) {
  const router = useRouter();
  const form = useForm<AddAdminAlertCommentSchema>({
    resolver: valibotResolver(addAdminAlertCommentSchema),
    defaultValues: { alertId, body: comment?.body ?? "" },
  });
  const body = useWatch({ control: form.control, name: "body" });
  const onError = ({ error }: { error: { serverError?: { message?: string } } }) => {
    toast.error(error.serverError?.message || "Could not save the comment.");
  };
  const add = useAction(addAdminAlertCommentAction, {
    onError,
    onSuccess: () => {
      toast.success("Comment added.");
      form.reset({ alertId, body: "" });
      router.refresh();
    },
  });
  const edit = useAction(editAdminAlertCommentAction, {
    onError,
    onSuccess: () => {
      toast.success("Comment saved.");
      onDone?.();
      router.refresh();
    },
  });

  const draft = selectCommentDraft(body);
  const isExecuting = add.isExecuting || edit.isExecuting;
  const canSubmit = draft.isSendable && !isExecuting;
  const submit = form.handleSubmit((values) => {
    if (comment) {
      edit.execute({ ...values, commentId: comment.id });
    } else {
      add.execute(values);
    }
  });

  return (
    <Form {...form}>
      <form method="post" onSubmit={submit} className="flex flex-col gap-2">
        <FormField
          control={form.control}
          name="body"
          render={({ field }) => (
            <FormItem>
              <FormLabel className={cn(comment && "sr-only")}>{comment ? "Edit comment" : "Add a comment"}</FormLabel>
              <FormControl>
                <MentionTextarea
                  {...field}
                  admins={admins}
                  placeholder="Write a comment. Type @ to mention an admin."
                  disabled={isExecuting}
                  onSubmitShortcut={() => {
                    if (canSubmit) {
                      void submit();
                    }
                  }}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        {draft.mentionCount > 0 ? <MentionPreview body={body} admins={admins} /> : null}
        <ComposerFooter
          draft={draft}
          isEditing={comment !== undefined}
          isExecuting={isExecuting}
          canSubmit={canSubmit}
          onCancel={onDone}
        />
      </form>
    </Form>
  );
}

function ComposerFooter({
  draft,
  isEditing,
  isExecuting,
  canSubmit,
  onCancel,
}: {
  draft: CommentDraft;
  isEditing: boolean;
  isExecuting: boolean;
  canSubmit: boolean;
  onCancel?: () => void;
}) {
  return (
    // The buttons sit on the left: the fixed corner banner of the root shell covers the bottom right.
    <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={!canSubmit}>
          {isEditing ? "Save" : "Comment"}
        </Button>
        {isEditing ? (
          <Button type="button" size="sm" variant="ghost" disabled={isExecuting} onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
      </div>
      <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
        <span className={cn("tabular-nums", draft.isOverLength && "text-destructive")}>
          {draft.length} / {ADMIN_ALERT_COMMENT_BODY_MAX_LENGTH} characters
        </span>
        <span className={cn("tabular-nums", draft.isOverMentions && "text-destructive")}>
          {draft.mentionCount} / {ADMIN_ALERT_COMMENT_MENTIONS_MAX} mentions
        </span>
      </p>
    </div>
  );
}

// The textarea shows the tokens, so the admin sees here which names the comment mentions.
function MentionPreview({ body, admins }: { body: string; admins: readonly MentionableAdmin[] }) {
  return (
    <div className="rounded-md bg-muted/40 px-3 py-2">
      <p className="text-xs font-medium text-muted-foreground">Preview</p>
      <CommentBody body={body} mentions={admins.map(({ id, name }) => ({ userId: id, name }))} />
    </div>
  );
}
