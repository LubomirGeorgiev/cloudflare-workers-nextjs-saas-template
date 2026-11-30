import "server-only";

import { and, desc, eq, lt } from "drizzle-orm";

import { CMS_ENTRY_VERSION_HISTORY_LIMIT } from "@/constants";
import { getDB } from "@/db";
import { cmsEntryVersionTable, type CmsEntry } from "@/db/schema";

// A small separate module: `publishing.ts` and `versions.ts` both append history, and an import
// between them would bring the other's dependencies into a bundle that does not need them.

/** The columns `cms_entry_version` stores. Callers resolve every value before they snapshot. */
type CmsEntryVersionSnapshot = Pick<
  CmsEntry,
  "title" | "content" | "fields" | "slug" | "seoDescription" | "status" | "publishedAt" | "featuredImageId"
>;

/** One `cms_entry_version` row, so the column list is written once for both rows a save can add. */
function versionRow({
  entryId,
  versionNumber,
  snapshot,
  createdBy,
}: {
  entryId: string;
  versionNumber: number;
  snapshot: CmsEntryVersionSnapshot;
  createdBy: string;
}) {
  return {
    entryId,
    versionNumber,
    title: snapshot.title,
    content: snapshot.content,
    fields: snapshot.fields,
    slug: snapshot.slug,
    seoDescription: snapshot.seoDescription,
    status: snapshot.status,
    // A restore of a scheduled version needs this date, or its publish job runs at once.
    publishedAt: snapshot.publishedAt,
    featuredImageId: snapshot.featuredImageId,
    createdBy,
  };
}

/**
 * Drops the oldest history rows above `CMS_ENTRY_VERSION_HISTORY_LIMIT`. Each row holds a full copy
 * of the body. A delete by version-number floor is one SELECT and one DELETE for any backlog. Only
 * the manual delete renumbers versions, so the floor cannot remove a newer row.
 */
export async function pruneCmsEntryVersions(entryId: string): Promise<void> {
  const db = getDB();

  const survivors = await db
    .select({ versionNumber: cmsEntryVersionTable.versionNumber })
    .from(cmsEntryVersionTable)
    .where(eq(cmsEntryVersionTable.entryId, entryId))
    .orderBy(desc(cmsEntryVersionTable.versionNumber))
    .limit(CMS_ENTRY_VERSION_HISTORY_LIMIT);

  const oldestKept = survivors.at(-1)?.versionNumber;

  if (survivors.length < CMS_ENTRY_VERSION_HISTORY_LIMIT || oldestKept === undefined) {
    return;
  }

  await db
    .delete(cmsEntryVersionTable)
    .where(and(
      eq(cmsEntryVersionTable.entryId, entryId),
      lt(cmsEntryVersionTable.versionNumber, oldestKept),
    ));
}

/**
 * Appends one `cms_entry_version` row for a change already in `cms_entry`, then prunes. Every
 * writer calls this. `createdBy` defaults to the entry's author. A revert passes the restored author.
 */
export async function recordCmsEntryVersion({
  existingEntry,
  snapshot,
  createdBy,
}: {
  existingEntry: CmsEntry;
  snapshot: CmsEntryVersionSnapshot;
  createdBy?: string;
}): Promise<void> {
  const db = getDB();

  const latestVersion = await db.query.cmsEntryVersionTable.findFirst({
    where: { entryId: existingEntry.id },
    orderBy: { versionNumber: "desc" },
  });

  // Version 1 snapshots the pre-change state because entry creation skips duplicate history. Both
  // rows go in one insert: a first save that wrote only the pre-change row would lose a version.
  const rows = [
    ...(latestVersion
      ? []
      : [versionRow({
        entryId: existingEntry.id,
        versionNumber: 1,
        snapshot: existingEntry,
        createdBy: existingEntry.createdBy,
      })]),
    versionRow({
      entryId: existingEntry.id,
      versionNumber: (latestVersion?.versionNumber ?? 1) + 1,
      snapshot,
      createdBy: createdBy ?? existingEntry.createdBy,
    }),
  ];

  await db.insert(cmsEntryVersionTable).values(rows);

  // Post-commit: the save and its history row are already written, so a prune failure must not
  // surface as a failed save. The next save prunes what this one could not.
  await pruneCmsEntryVersions(existingEntry.id).catch((error: unknown) => {
    console.error("Failed to prune CMS entry version history", { entryId: existingEntry.id, error });
  });
}
