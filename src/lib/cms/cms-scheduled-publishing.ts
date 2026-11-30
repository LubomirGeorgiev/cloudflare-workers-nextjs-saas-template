import "server-only";

import { and, eq, lte } from "drizzle-orm";

import { CMS_ENTRY_STATUS } from "@/app/enums";
import { getDB } from "@/db";
import { cmsEntryTable, type CmsEntry } from "@/db/schema";
import { PUBLISH_STATE_CHANGES } from "@/lib/cms/cms-invalidation-scopes";
import { finalizePublishedEntry } from "@/lib/cms/entry/publishing";

/**
 * The queue timer's entry point. It checks only whether the entry is due: `@/lib/cms/entry/publishing`
 * publishes. It writes no version row, because the editor wrote one when it scheduled the entry.
 */
export async function publishScheduledCmsEntryIfDue({
  entryId,
  now = new Date(),
}: {
  entryId: string;
  now?: Date;
}): Promise<CmsEntry | null> {
  const db = getDB();
  const [updatedEntry] = await db
    .update(cmsEntryTable)
    .set({ status: CMS_ENTRY_STATUS.PUBLISHED })
    .where(and(
      eq(cmsEntryTable.id, entryId),
      eq(cmsEntryTable.status, CMS_ENTRY_STATUS.SCHEDULED),
      lte(cmsEntryTable.publishedAt, now),
    ))
    .returning();

  if (!updatedEntry) {
    return null;
  }

  // The update matched only a `scheduled` row, so the row went live here.
  await finalizePublishedEntry({ entry: updatedEntry, publishStateChange: PUBLISH_STATE_CHANGES.PUBLISHED });

  return updatedEntry;
}
