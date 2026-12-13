import "server-only";

import { getDB } from "@/db";
import { isLiveAdminUser } from "@/lib/admin/admin-principal";

// The one rule for who gets an admin email: a live admin who opted in to that email and has an
// address. A job lists the user ids. The email job reads one user again at send time, so a
// demotion or an opt-out stops an email that is still in the queue.

const RECIPIENT_COLUMNS = {
  columns: { userId: true, emailErrorsEnabled: true, emailCommentsEnabled: true },
  with: { user: { columns: { email: true, role: true, bannedAt: true } } },
} as const;

/** The user ids that get the email for an error alert now. */
export async function listAlertEmailRecipientIds(): Promise<string[]> {
  const rows = await getDB().query.adminNotificationPreferenceTable.findMany({
    where: { emailErrorsEnabled: true },
    ...RECIPIENT_COLUMNS,
  });

  return rows.flatMap((row) => (selectRecipientAddress({ row, topic: "errors" }) === null ? [] : [row.userId]));
}

/** The address of one error email recipient, or null when the user no longer gets the email. */
export async function loadAlertEmailAddress(userId: string): Promise<string | null> {
  return loadRecipientAddress({ userId, topic: "errors" });
}

/** The address of one comment email recipient, or null when the user no longer gets the email. */
export async function loadCommentEmailAddress(userId: string): Promise<string | null> {
  return loadRecipientAddress({ userId, topic: "comments" });
}

/** The comment email choice of a preference row. No row and null are off. */
export function hasCommentEmailOptIn(preference: { emailCommentsEnabled: boolean | null } | null): boolean {
  return preference?.emailCommentsEnabled === true;
}

/** A cheap gate for the push sweep: one opt-in row, with no role check. */
export async function hasAlertEmailOptIn(): Promise<boolean> {
  const row = await getDB().query.adminNotificationPreferenceTable.findFirst({
    where: { emailErrorsEnabled: true },
    columns: { id: true },
  });

  return row !== undefined;
}

async function loadRecipientAddress({ userId, topic }: { userId: string; topic: EmailTopic }): Promise<string | null> {
  const row = await getDB().query.adminNotificationPreferenceTable.findFirst({
    where: { userId },
    ...RECIPIENT_COLUMNS,
  });

  return row ? selectRecipientAddress({ row, topic }) : null;
}

function selectRecipientAddress({
  row: { emailErrorsEnabled, emailCommentsEnabled, user },
  topic,
}: {
  row: {
    emailErrorsEnabled: boolean;
    emailCommentsEnabled: boolean | null;
    user: { email: string | null; role: string; bannedAt: Date | null };
  };
  topic: EmailTopic;
}): string | null {
  const optedIn = topic === "errors" ? emailErrorsEnabled : hasCommentEmailOptIn({ emailCommentsEnabled });

  return optedIn && user.email && isLiveAdminUser(user) ? user.email : null;
}

type EmailTopic = "errors" | "comments";
