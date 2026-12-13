"use server";

import { revalidatePath } from "next/cache";

import {
  addAdminAlertComment,
  deleteAdminAlertComment,
  editAdminAlertComment,
} from "@/lib/admin-alerts/alert-comments";
import { selectAdminAlertPath } from "@/lib/admin-alerts/alert-rules";
import { actionClient } from "@/lib/safe-action";
import {
  addAdminAlertCommentSchema,
  deleteAdminAlertCommentSchema,
  editAdminAlertCommentSchema,
} from "@/schemas/admin-alert-comments.schema";
import { requireAdmin } from "@/utils/auth";

// The author is the admin of the session. The services refuse an edit or a delete of a comment
// of another admin, so the own-only rule has one home.

export const addAdminAlertCommentAction = actionClient
  .metadata({ actionName: "addAdminAlertCommentAction" })
  .inputSchema(addAdminAlertCommentSchema)
  .action(async ({ parsedInput: input }) => {
    const session = await requireAdmin();
    const comment = await addAdminAlertComment({ ...input, authorId: session.userId });

    revalidatePath(selectAdminAlertPath(input.alertId));

    return { comment };
  });

export const editAdminAlertCommentAction = actionClient
  .metadata({ actionName: "editAdminAlertCommentAction" })
  .inputSchema(editAdminAlertCommentSchema)
  .action(async ({ parsedInput: input }) => {
    const session = await requireAdmin();
    const comment = await editAdminAlertComment({ ...input, authorId: session.userId });

    revalidatePath(selectAdminAlertPath(input.alertId));

    return { comment };
  });

export const deleteAdminAlertCommentAction = actionClient
  .metadata({ actionName: "deleteAdminAlertCommentAction" })
  .inputSchema(deleteAdminAlertCommentSchema)
  .action(async ({ parsedInput: input }) => {
    const session = await requireAdmin();

    await deleteAdminAlertComment({ ...input, authorId: session.userId });

    revalidatePath(selectAdminAlertPath(input.alertId));

    return { commentId: input.commentId };
  });
