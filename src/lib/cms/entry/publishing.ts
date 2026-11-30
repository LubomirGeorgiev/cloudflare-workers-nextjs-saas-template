import "server-only";

import { eq } from "drizzle-orm";

import { CMS_ENTRY_STATUS } from "@/app/enums";
import { getDB } from "@/db";
import { cmsEntryTable, type CmsEntry } from "@/db/schema";
import {
  getKnownCmsCollectionSlug,
  invalidateEntryAndCollection,
} from "@/lib/cms/cms-cache-invalidation";
import {
  getPublishStateChange,
  type PublishStateChange,
} from "@/lib/cms/cms-invalidation-scopes";
import { syncCmsEntrySearch } from "@/lib/cms/cms-search";
import { recordCmsEntryVersion } from "@/lib/cms/entry/version-history";
import { SCHEDULED_JOB_TYPES } from "@/lib/scheduler/jobs";
import { deleteScheduledJobs, scheduleJob } from "@/lib/scheduler/scheduler";
import { getCloudflareContext } from "@/utils/cloudflare-context";

/**
 * Publish state of a CMS entry: its timer, the history row every status change leaves behind, and
 * the effects a row going live must have. Kept out of `mutations.ts` because reaching that module
 * drags the editor extension tree into the Worker API bundle and the OpenAPI generator's graph.
 */

function getCmsPublishJobDedupeKey(entryId: string): string {
  return `cms-entry:${entryId}`;
}

export async function deleteCmsPublishSchedule(entryId: string): Promise<void> {
  await deleteScheduledJobs({
    type: SCHEDULED_JOB_TYPES.CMS_PUBLISH_ENTRY,
    dedupeKey: getCmsPublishJobDedupeKey(entryId),
  });
}

export async function syncCmsPublishSchedule(
  entry: Pick<CmsEntry, "id" | "status" | "publishedAt">
): Promise<void> {
  const { env } = await getCloudflareContext();
  const queue = env.SCHEDULER_QUEUE;

  if (entry.status !== CMS_ENTRY_STATUS.SCHEDULED || !entry.publishedAt) {
    await deleteCmsPublishSchedule(entry.id);
    return;
  }

  await scheduleJob({
    queue,
    type: SCHEDULED_JOB_TYPES.CMS_PUBLISH_ENTRY,
    dedupeKey: getCmsPublishJobDedupeKey(entry.id),
    payload: { entryId: entry.id },
    runAt: entry.publishedAt,
  });
}

/**
 * The steps after a row goes to `published` outside an App Router request: reindex, then
 * `invalidateEntryAndCollection`. The timer and the internal admin API have no request scope, so
 * they cannot use `revalidateCmsEntryPaths`.
 */
export async function finalizePublishedEntry({
  entry,
  publishStateChange,
}: {
  entry: CmsEntry;
  // `null` when the row was published before: a retry changes no header link.
  publishStateChange: PublishStateChange | null;
}): Promise<void> {
  await syncCmsEntrySearch({
    entryId: entry.id,
    collection: entry.collection,
    slug: entry.slug,
    title: entry.title,
    seoDescription: entry.seoDescription,
    content: entry.content,
  });

  const collectionSlug = getKnownCmsCollectionSlug(entry.collection);

  await invalidateEntryAndCollection({
    collectionSlug,
    slug: entry.slug,
    warm: true,
    publishStateChange,
  });
}

/**
 * Publish an entry now, from any status. `publishedAt` is set only when empty, so an archived entry
 * keeps its date. Returns null when the entry does not exist, and the caller decides the refusal.
 */
export async function publishCmsEntryNow({
  entryId,
  now = new Date(),
}: {
  entryId: string;
  now?: Date;
}): Promise<CmsEntry | null> {
  const db = getDB();
  const existingEntry = await db.query.cmsEntryTable.findFirst({ where: { id: entryId } });

  if (!existingEntry) {
    return null;
  }

  const [updatedEntry] = await db
    .update(cmsEntryTable)
    .set({
      status: CMS_ENTRY_STATUS.PUBLISHED,
      ...(existingEntry.publishedAt ? {} : { publishedAt: now }),
    })
    .where(eq(cmsEntryTable.id, entryId))
    .returning();

  if (!updatedEntry) {
    return null;
  }

  // A retry of an already published entry changes nothing, so it leaves no history row either.
  if (existingEntry.status !== CMS_ENTRY_STATUS.PUBLISHED) {
    await recordCmsEntryVersion({
      existingEntry,
      snapshot: {
        title: existingEntry.title,
        content: existingEntry.content,
        fields: existingEntry.fields,
        slug: existingEntry.slug,
        seoDescription: existingEntry.seoDescription,
        status: CMS_ENTRY_STATUS.PUBLISHED,
        publishedAt: updatedEntry.publishedAt,
        featuredImageId: existingEntry.featuredImageId,
      },
    });
  }

  // A scheduled entry that is published by hand must not also fire its timer later.
  await deleteCmsPublishSchedule(entryId);
  await finalizePublishedEntry({
    entry: updatedEntry,
    publishStateChange: getPublishStateChange({
      statusBefore: existingEntry.status,
      statusAfter: updatedEntry.status,
    }),
  });

  return updatedEntry;
}
