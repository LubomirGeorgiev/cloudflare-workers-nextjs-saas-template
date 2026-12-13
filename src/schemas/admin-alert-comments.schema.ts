import { ADMIN_ALERT_COMMENT_BODY_MAX_LENGTH } from "@/constants";
import { trimmedString, v } from "@/lib/validation";
import { idField } from "@/schemas/fields";

// Staff-only inputs, so messages are inline English, as in `admin-notifications.schema.ts`. The
// mention cap and the live admin check are in the write (`src/lib/admin-alerts/alert-comments.ts`).

/** The text of a comment, with its mention tokens (`src/lib/admin-alerts/alert-mentions.ts`). */
export const adminAlertCommentBodyField = trimmedString({
  min: 1,
  max: ADMIN_ALERT_COMMENT_BODY_MAX_LENGTH,
  minMessage: "A comment is required",
  maxMessage: `A comment must be at most ${ADMIN_ALERT_COMMENT_BODY_MAX_LENGTH} characters`,
});

const alertIdField = idField("Alert ID is required");
const commentIdField = idField("Comment ID is required");

export const addAdminAlertCommentSchema = v.object({
  alertId: alertIdField,
  body: adminAlertCommentBodyField,
});

export const editAdminAlertCommentSchema = v.object({
  alertId: alertIdField,
  commentId: commentIdField,
  body: adminAlertCommentBodyField,
});

export const deleteAdminAlertCommentSchema = v.object({
  alertId: alertIdField,
  commentId: commentIdField,
});

export type AddAdminAlertCommentSchema = v.InferOutput<typeof addAdminAlertCommentSchema>;
