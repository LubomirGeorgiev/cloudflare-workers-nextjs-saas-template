import "server-only";

import { and, eq } from "drizzle-orm";

import type { getDB } from "@/db";
import { adminNotificationPreferenceTable, pushSubscriptionTable } from "@/db/schema";
import { PUSH_CHANNELS } from "@/lib/push/push-rules";

/**
 * The deletes that stop all admin notifications to a user: every admin push device, with its
 * settings, and the email choice. Push devices of other channels stay.
 * The caller puts them in the same D1 batch as the write that ends the admin role.
 */
export function adminNotificationCleanupStatements({
  db,
  userId,
}: {
  db: ReturnType<typeof getDB>;
  userId: string;
}) {
  return [
    db.delete(pushSubscriptionTable).where(and(
      eq(pushSubscriptionTable.userId, userId),
      eq(pushSubscriptionTable.channel, PUSH_CHANNELS.ADMIN),
    )),
    db.delete(adminNotificationPreferenceTable).where(eq(adminNotificationPreferenceTable.userId, userId)),
  ] as const;
}
