import "server-only";

import type { JSONContent } from "@tiptap/core";
import { and, desc, eq, notExists, sql } from "drizzle-orm";

import { CACHE_TAGS } from "@/constants/cache-tags";
import { EDGE_HTML_ZONE_PURGE_OUTCOME } from "@/constants/edge-html-cache";
import { getDB } from "@/db";
import { cmsEntryMediaTable, cmsEntryTable, cmsMediaTable } from "@/db/schema";
import { ActionError } from "@/lib/action-error";
import { type CmsEntryRef, invalidateCmsEntries } from "@/lib/cms/cms-cache-invalidation";
import { reportCmsCachePurge, selectCmsCachePurgeOutcome } from "@/lib/cms/cms-cache-purge-report";
import { syncCmsEntrySearch } from "@/lib/cms/cms-search";
import { purgeWorkersCacheAfterWrite } from "@/lib/edge/purge-workers-cache-after-write";
import { chunk } from "@/utils/chunk";
import { getCloudflareContext } from "@/utils/cloudflare-context";
import { mapInBatches } from "@/utils/map-in-batches";

// D1 runs each batch as one transaction; a smaller batch keeps one statement count well inside its limits.
const ENTRY_CONTENT_UPDATE_BATCH_SIZE = 50;
const ENTRY_SEARCH_SYNC_BATCH_SIZE = 10;

// The CMS media rules for the admin panel and the internal API. Neither checks the caller: the panel
// uses `requireAdmin` and the internal API uses `adminOperation`.

/** One page of media, newest first, with the number of entries that use each file. */
export async function listCmsMedia({ page, limit }: { page: number; limit: number }) {
  const db = getDB();
  const offset = (page - 1) * limit;

  const [media, [{ count }]] = await Promise.all([
    db
      .select({
        id: cmsMediaTable.id,
        fileName: cmsMediaTable.fileName,
        mimeType: cmsMediaTable.mimeType,
        sizeInBytes: cmsMediaTable.sizeInBytes,
        bucketKey: cmsMediaTable.bucketKey,
        width: cmsMediaTable.width,
        height: cmsMediaTable.height,
        alt: cmsMediaTable.alt,
        uploadedBy: cmsMediaTable.uploadedBy,
        createdAt: cmsMediaTable.createdAt,
        updatedAt: cmsMediaTable.updatedAt,
        // Counted in the page query, so a large page binds no id list past D1's parameter limit.
        usageCount: sql<number>`count(distinct ${cmsEntryMediaTable.entryId})`.mapWith(Number),
      })
      .from(cmsMediaTable)
      .leftJoin(cmsEntryMediaTable, eq(cmsEntryMediaTable.mediaId, cmsMediaTable.id))
      .groupBy(cmsMediaTable.id)
      .orderBy(desc(cmsMediaTable.createdAt))
      .limit(limit)
      .offset(offset),
    db
      .select({ count: sql<number>`count(*)` })
      .from(cmsMediaTable),
  ]);

  return { media, total: Number(count) };
}

/** A media file and the entries that use it, newest entry first. */
export async function getCmsMediaDetails({ mediaId }: { mediaId: string }) {
  const db = getDB();
  const [media] = await db
    .select()
    .from(cmsMediaTable)
    .where(eq(cmsMediaTable.id, mediaId));

  if (!media) {
    throw new ActionError("NOT_FOUND", "Media not found");
  }

  const relatedEntries = await db
    .select({
      id: cmsEntryTable.id,
      title: cmsEntryTable.title,
      slug: cmsEntryTable.slug,
      collection: cmsEntryTable.collection,
      status: cmsEntryTable.status,
      createdAt: cmsEntryTable.createdAt,
    })
    .from(cmsEntryMediaTable)
    .innerJoin(cmsEntryTable, eq(cmsEntryMediaTable.entryId, cmsEntryTable.id))
    .where(eq(cmsEntryMediaTable.mediaId, mediaId))
    .orderBy(desc(cmsEntryTable.createdAt));

  return { media, relatedEntries };
}

/** The media rows for one R2 key. The key is unique, so the list has one row or none. */
export async function getCmsMediaByBucketKey({ bucketKey }: { bucketKey: string }) {
  return getDB()
    .select({
      id: cmsMediaTable.id,
      fileName: cmsMediaTable.fileName,
      bucketKey: cmsMediaTable.bucketKey,
      alt: cmsMediaTable.alt,
      width: cmsMediaTable.width,
      height: cmsMediaTable.height,
    })
    .from(cmsMediaTable)
    .where(eq(cmsMediaTable.bucketKey, bucketKey));
}

/**
 * Saves the alt text and the size of a media file, and copies them into every image node that shows
 * the file. An empty alt clears it. Returns the saved row.
 */
export async function updateCmsMedia({
  mediaId,
  alt,
  width,
  height,
}: {
  mediaId: string;
  alt?: string;
  width?: number;
  height?: number;
}) {
  const db = getDB();
  // An empty alt clears it, so the media row and its image nodes match media that never had one.
  const updates: ImageAttributeUpdates = {
    ...(alt !== undefined && { alt: alt || null }),
    ...(width !== undefined && { width }),
    ...(height !== undefined && { height }),
  };
  const hasUpdates = Object.keys(updates).length > 0;

  const [media] = hasUpdates
    ? await db
      .update(cmsMediaTable)
      .set(updates)
      .where(eq(cmsMediaTable.id, mediaId))
      .returning()
    : await db
      .select()
      .from(cmsMediaTable)
      .where(eq(cmsMediaTable.id, mediaId));

  if (!media) {
    throw new ActionError("NOT_FOUND", "Media not found");
  }

  // The media row saves first. If the entry writes fail, the same request again repairs them.
  if (hasUpdates) {
    await updateImageNodesOfEntries({ mediaId, bucketKey: media.bucketKey, updates });
  }

  return media;
}

/**
 * Deletes a media file that no entry uses: the row, then the R2 object, then the edge copy. A file
 * in use is refused with `CONFLICT`. The purge outcome goes to the CMS purge report.
 */
export async function deleteCmsMedia({ mediaId }: { mediaId: string }): Promise<void> {
  const db = getDB();
  // Checked before the row delete, so a missing binding never leaves the file without its row.
  const { env } = await getCloudflareContext();

  if (!env.R2_BUCKET) {
    throw (await findMediaDeleteRefusal({ mediaId }))
      ?? new ActionError("INTERNAL_SERVER_ERROR", "R2 bucket not configured");
  }

  // One conditional delete, so an entry that starts to use the file cannot slip in after a check.
  // The usage rows include content images and featured images (position -1).
  const [deleted] = await db
    .delete(cmsMediaTable)
    .where(and(
      eq(cmsMediaTable.id, mediaId),
      notExists(
        db
          .select({ mediaId: cmsEntryMediaTable.mediaId })
          .from(cmsEntryMediaTable)
          .where(eq(cmsEntryMediaTable.mediaId, mediaId)),
      ),
    ))
    .returning({ bucketKey: cmsMediaTable.bucketKey });

  if (!deleted) {
    throw (await findMediaDeleteRefusal({ mediaId }))
      ?? new ActionError("NOT_FOUND", "Media not found");
  }

  // Row first: if the R2 delete then fails, the orphan sweep in `retention.ts` removes the file.
  await env.R2_BUCKET.delete(deleted.bucketKey);

  // The image route and `/_next/image` tag each copy with the R2 key. Never throws. No KV tag
  // and no stored page names the file, so it skips `runCmsCacheInvalidation`.
  const workersCachePurge = await purgeWorkersCacheAfterWrite({
    tags: [CACHE_TAGS.cmsMedia(deleted.bucketKey)],
  });

  // The delete stands either way. `cachePurge` tells the admin that the edge copy can stay.
  reportCmsCachePurge(selectCmsCachePurgeOutcome({
    zonePurge: EDGE_HTML_ZONE_PURGE_OUTCOME.NONE,
    workersCachePurge,
  }));
}

/** Why a media file cannot go: it does not exist, or an entry uses it. Null when neither is true. */
async function findMediaDeleteRefusal({ mediaId }: { mediaId: string }): Promise<ActionError | null> {
  const db = getDB();
  const [[media], [usage]] = await Promise.all([
    db.select({ id: cmsMediaTable.id }).from(cmsMediaTable).where(eq(cmsMediaTable.id, mediaId)),
    db
      .select({ count: sql<number>`count(*)` })
      .from(cmsEntryMediaTable)
      .where(eq(cmsEntryMediaTable.mediaId, mediaId)),
  ]);

  if (!media) {
    return new ActionError("NOT_FOUND", "Media not found");
  }

  if (usage.count > 0) {
    return new ActionError("CONFLICT", `Cannot delete media: it is used in ${usage.count} entry/entries`);
  }

  return null;
}

async function updateImageNodesOfEntries({
  mediaId,
  bucketKey,
  updates,
}: {
  mediaId: string;
  bucketKey: string;
  updates: ImageAttributeUpdates;
}): Promise<void> {
  const db = getDB();
  const relatedEntries = await db
    .select({
      id: cmsEntryTable.id,
      slug: cmsEntryTable.slug,
      collection: cmsEntryTable.collection,
      title: cmsEntryTable.title,
      seoDescription: cmsEntryTable.seoDescription,
      content: cmsEntryTable.content,
    })
    .from(cmsEntryMediaTable)
    .innerJoin(cmsEntryTable, eq(cmsEntryMediaTable.entryId, cmsEntryTable.id))
    .where(eq(cmsEntryMediaTable.mediaId, mediaId));

  // The content objects change in place, so each changed entry is ready to write.
  const changedEntries = relatedEntries.filter((entry) =>
    updateImageNodesInContent({ content: entry.content, bucketKey, updates })
  );

  if (changedEntries.length === 0) {
    return;
  }

  for (const entryChunk of chunk({ items: changedEntries, size: ENTRY_CONTENT_UPDATE_BATCH_SIZE })) {
    const [firstUpdate, ...otherUpdates] = entryChunk.map((entry) =>
      db
        .update(cmsEntryTable)
        .set({ content: entry.content })
        .where(eq(cmsEntryTable.id, entry.id))
    );
    await db.batch([firstUpdate, ...otherUpdates]);
  }

  await mapInBatches({
    items: changedEntries,
    batchSize: ENTRY_SEARCH_SYNC_BATCH_SIZE,
    fn: (entry) => syncCmsEntrySearch({
      entryId: entry.id,
      collection: entry.collection,
      slug: entry.slug,
      title: entry.title,
      seoDescription: entry.seoDescription,
      content: entry.content,
    }),
  });

  // One call for every changed entry, so the write sends one Workers Caching purge.
  await invalidateCmsEntries({
    entries: changedEntries.map((entry): CmsEntryRef => ({
      collection: entry.collection,
      slug: entry.slug,
    })),
  });
}

function updateImageNodesInContent({
  content,
  bucketKey,
  updates,
}: {
  content: JSONContent;
  bucketKey: string;
  updates: ImageAttributeUpdates;
}): boolean {
  if (!content) {
    return false;
  }

  let hasChanges = false;

  // Match both full API URLs and bucket keys
  const srcPath = content.type === "image" ? content.attrs?.src as string | undefined : undefined;

  if (content.attrs && srcPath?.includes(bucketKey)) {
    hasChanges = applyImageAttributeUpdates({ attrs: content.attrs, updates });
  }

  if (Array.isArray(content.content)) {
    for (const child of content.content) {
      if (updateImageNodesInContent({ content: child, bucketKey, updates })) {
        hasChanges = true;
      }
    }
  }

  return hasChanges;
}

/** Writes the new values into the image attrs. Returns true only when a value really changed. */
function applyImageAttributeUpdates({
  attrs,
  updates,
}: {
  attrs: Record<string, unknown>;
  updates: ImageAttributeUpdates;
}): boolean {
  const nextAttrs = {
    // The editor shows the alt text as the image title, so the two stay equal.
    ...(updates.alt !== undefined && { alt: updates.alt, title: updates.alt }),
    ...(updates.width !== undefined && { width: updates.width }),
    ...(updates.height !== undefined && { height: updates.height }),
  };
  let changed = false;

  for (const [key, value] of Object.entries(nextAttrs)) {
    if (attrs[key] !== value) {
      attrs[key] = value;
      changed = true;
    }
  }

  return changed;
}

interface ImageAttributeUpdates {
  alt?: string | null;
  width?: number;
  height?: number;
}
