import "server-only";

import { and, count, gt, inArray, isNull, lt, type SQL, type SQLWrapper } from "drizzle-orm";
import type { SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";

import { CMS_ENTRY_VERSION_HISTORY_LIMIT, CMS_IMAGES_BASE_PATH } from "@/constants";
import { CACHE_TAGS } from "@/constants/cache-tags";
import {
  CMS_VERSION_BACKLOG_PAGE_SIZE,
  CMS_VERSION_PRUNE_BATCH_SIZE,
  R2_DELETE_KEYS_PER_CALL,
  R2_ORPHAN_CURSOR_KV_KEY,
  R2_ORPHAN_CURSOR_TTL_SECONDS,
  R2_ORPHAN_LIST_PAGE_SIZE,
  R2_ORPHAN_LOOKUP_CHUNK_SIZE,
  R2_ORPHAN_LOOKUP_CONCURRENCY,
  R2_ORPHAN_MAX_DELETES_PER_RUN,
  R2_ORPHAN_MAX_PAGES_PER_RUN,
  R2_ORPHAN_MIN_AGE_HOURS,
  RETENTION_DELETE_BATCH_SIZE,
  RETENTION_SWEEP_PAGE_SIZE,
} from "@/constants/retention";
import { getDB } from "@/db";
import {
  adminAlertCommentTable,
  adminAlertTable,
  apiKeyTable,
  cmsEntryVersionTable,
  cmsMediaTable,
  teamInvitationTable,
} from "@/db/schema";
import { isExpiredAdminAlert } from "@/lib/admin-alerts/admin-alerts";
import { deleteApiKeysByIds } from "@/lib/api-keys/delete-api-keys";
import { isDeadApiKey } from "@/lib/api-keys/liveness";
import { pruneCmsEntryVersions } from "@/lib/cms/entry/version-history";
import { purgeWorkersCacheAfterWrite } from "@/lib/edge/purge-workers-cache-after-write";
import { chunk } from "@/utils/chunk";
import { mapInBatches } from "@/utils/map-in-batches";

/**
 * Delete every API key that is revoked or expired. Authentication already refuses them, so there
 * is no grace period. The DELETE repeats the predicate because D1 has no transactions. The helper
 * also drops each key's KV snapshot, which nothing can find after the row is gone.
 */
export async function purgeExpiredApiKeys(now = new Date()): Promise<number> {
  const candidates = await getDB()
    .select({ id: apiKeyTable.id })
    .from(apiKeyTable)
    .where(isDeadApiKey({ now }))
    .limit(RETENTION_SWEEP_PAGE_SIZE);

  return deleteApiKeysByIds({ ids: candidates.map((row) => row.id), onlyDeadAt: now });
}

/**
 * Delete invitations that expired without acceptance. They are already refused and hidden.
 * Keep accepted invitations: each one records a join and stays as long as the team.
 */
export async function purgeExpiredTeamInvitations(now = new Date()): Promise<number> {
  return deleteMatchingRows({
    table: teamInvitationTable,
    idColumn: teamInvitationTable.id,
    isExpired: and(isNull(teamInvitationTable.acceptedAt), lt(teamInvitationTable.expiresAt, now)),
  });
}

/**
 * Delete admin alerts past their retention, and their comments in the same D1 batch. The rule is
 * `isExpiredAdminAlert`. The comment delete selects the alerts with the same rule, so a comment goes
 * only with its alert, and an alert never goes without its comments.
 */
export async function purgeExpiredAdminAlerts(now = new Date()): Promise<number> {
  return deleteMatchingRows({
    table: adminAlertTable,
    idColumn: adminAlertTable.id,
    isExpired: isExpiredAdminAlert({ now }),
    dependentDeletes: (expiredIds) => [
      getDB().delete(adminAlertCommentTable).where(inArray(adminAlertCommentTable.alertId, expiredIds)),
    ],
  });
}

/**
 * Prune every entry whose version history is over the cap. The write path prunes only on save, so
 * an entry that is not edited again keeps its old rows. This uses the same prune as the write path.
 */
export async function purgeExcessCmsEntryVersions(): Promise<number> {
  const backlogged = await getDB()
    .select({ entryId: cmsEntryVersionTable.entryId })
    .from(cmsEntryVersionTable)
    .groupBy(cmsEntryVersionTable.entryId)
    .having(gt(count(), CMS_ENTRY_VERSION_HISTORY_LIMIT))
    .limit(CMS_VERSION_BACKLOG_PAGE_SIZE);

  if (backlogged.length === 0) {
    return 0;
  }

  await mapInBatches({
    items: backlogged,
    batchSize: CMS_VERSION_PRUNE_BATCH_SIZE,
    fn: (row) => pruneCmsEntryVersions(row.entryId),
  });

  console.info(`purgeExcessCmsEntryVersions: pruned the history of ${backlogged.length} entries`);

  return backlogged.length;
}

/**
 * Deletes one page of the rows that `isExpired` selects, in chunks. Each DELETE repeats the
 * predicate. `dependentDeletes` run first in the same D1 batch, on the ids that still match.
 */
async function deleteMatchingRows({
  table,
  idColumn,
  isExpired,
  dependentDeletes,
}: {
  table: SQLiteTable;
  idColumn: SQLiteColumn;
  isExpired: SQL | undefined;
  dependentDeletes?: (expiredIds: SQLWrapper) => [BatchStatement, ...BatchStatement[]];
}): Promise<number> {
  const db = getDB();
  const candidates = await db
    .select({ id: idColumn })
    .from(table)
    .where(isExpired)
    .limit(RETENTION_SWEEP_PAGE_SIZE);

  let deletedCount = 0;

  // A failed chunk aborts the run and is not retried here. The predicate selects it again on the
  // next run, so the only cost is a delay of one interval.
  for (const batch of chunk({ items: candidates, size: RETENTION_DELETE_BATCH_SIZE })) {
    const stillExpired = and(inArray(idColumn, batch.map((row) => row.id)), isExpired);
    const rowDelete = db.delete(table).where(stillExpired);

    if (!dependentDeletes) {
      deletedCount += (await rowDelete).meta.changes;
      continue;
    }

    const expiredIds = db.select({ id: idColumn }).from(table).where(stillExpired);
    const results = await db.batch([...dependentDeletes(expiredIds), rowDelete]);

    deletedCount += results.at(-1)?.meta.changes ?? 0;
  }

  return deletedCount;
}

type BatchStatement = Parameters<ReturnType<typeof getDB>["batch"]>[0][number];

// Fails toward the top of the bucket. An unreadable cursor only costs the run its resume point, and
// re-walking the head deletes nothing it should not.
async function readOrphanCursor(kv: KVNamespace): Promise<string | undefined> {
  try {
    return (await kv.get(R2_ORPHAN_CURSOR_KV_KEY)) ?? undefined;
  } catch (error) {
    console.error("purgeOrphanedR2Objects: could not read the stored cursor", error);
    return undefined;
  }
}

// `undefined` means the walk is complete, so the key goes away and the next run starts at the top.
async function saveOrphanCursor({
  kv,
  cursor,
}: {
  kv: KVNamespace;
  cursor: string | undefined;
}): Promise<void> {
  if (cursor === undefined) {
    await kv.delete(R2_ORPHAN_CURSOR_KV_KEY);
    return;
  }

  await kv.put(R2_ORPHAN_CURSOR_KV_KEY, cursor, {
    expirationTtl: R2_ORPHAN_CURSOR_TTL_SECONDS,
  });
}

// R2 names no error code for a cursor it no longer accepts, so any failure of the first list with a
// stored cursor is read as staleness: drop the cursor and walk from the top in this same run.
async function listOrphanPage({
  bucket,
  kv,
  cursor,
  allowStaleCursorRetry,
}: {
  bucket: R2Bucket;
  kv: KVNamespace;
  cursor: string | undefined;
  allowStaleCursorRetry: boolean;
}): Promise<{ listed: R2Objects; restarted: boolean }> {
  const options = { prefix: `${CMS_IMAGES_BASE_PATH}/`, limit: R2_ORPHAN_LIST_PAGE_SIZE };

  try {
    return { listed: await bucket.list({ ...options, cursor }), restarted: false };
  } catch (error) {
    if (!allowStaleCursorRetry) {
      throw error;
    }

    console.warn("purgeOrphanedR2Objects: stored cursor rejected, restarting the walk", error);
    await saveOrphanCursor({ kv, cursor: undefined });

    return { listed: await bucket.list(options), restarted: true };
  }
}

// Which of `keys` no `cms_media` row names. Tested a chunk at a time, so the sweep never depends on
// the table fitting in memory and has no row ceiling. The chunks are independent reads, so a few
// run together instead of one after the other.
async function findOrphanKeys(keys: string[]): Promise<string[]> {
  const db = getDB();

  const rowsPerChunk = await mapInBatches({
    items: chunk({ items: keys, size: R2_ORPHAN_LOOKUP_CHUNK_SIZE }),
    batchSize: R2_ORPHAN_LOOKUP_CONCURRENCY,
    // Equality on the whole key, never a prefix match: a key the query returns has a row, and
    // only a key it does not return is an orphan.
    fn: (lookupChunk) => db
      .select({ bucketKey: cmsMediaTable.bucketKey })
      .from(cmsMediaTable)
      .where(inArray(cmsMediaTable.bucketKey, lookupChunk)),
  });

  const referencedKeys = new Set(rowsPerChunk.flat().map((row) => row.bucketKey));

  return keys.filter((key) => !referencedKeys.has(key));
}

// Deletes as much of `orphans` as `budget` allows, and reports whether the budget cut the list
// short. One `delete` call per slice, not one per key: R2 takes a whole key list in one subrequest.
// An R2 delete is unrecoverable and nothing else records it, so the keys are named in the log.
async function deleteOrphansWithinBudget({
  bucket,
  orphans,
  budget,
}: {
  bucket: R2Bucket;
  orphans: string[];
  budget: number;
}): Promise<{ deletedCount: number; hitBudget: boolean }> {
  const hitBudget = orphans.length >= budget;
  const keys = hitBudget ? orphans.slice(0, budget) : orphans;

  for (const batch of chunk({ items: keys, size: R2_DELETE_KEYS_PER_CALL })) {
    await bucket.delete(batch);
    // Per batch, so a later failed delete does not leave an earlier deleted image at the edge.
    await purgeWorkersCacheAfterWrite({ tags: batch.map((key) => CACHE_TAGS.cmsMedia(key)) });
  }

  if (keys.length > 0) {
    console.info(`purgeOrphanedR2Objects: deleted ${keys.length} orphaned object(s)`, keys);
  }

  return { deletedCount: keys.length, hitBudget };
}

/**
 * Delete CMS image objects in R2 that no `cms_media` row names. The upload puts the object before
 * the row, so a failure between them leaves an orphan. Objects younger than `R2_ORPHAN_MIN_AGE_HOURS`
 * stay. A fork that writes under this prefix by other means turns off `R2_ORPHAN_SWEEP_ENABLED`.
 */
export async function purgeOrphanedR2Objects({
  bucket,
  kv,
  now = new Date(),
}: {
  bucket: R2Bucket;
  kv: KVNamespace;
  now?: Date;
}): Promise<number> {
  const oldestSweepable = new Date(now.getTime() - R2_ORPHAN_MIN_AGE_HOURS * 60 * 60 * 1000);
  let cursor = await readOrphanCursor(kv);
  let deletedCount = 0;
  let pagesWalked = 0;
  let stoppedBy: "completed walk" | "delete cap" | "page cap" = "page cap";

  for (let page = 0; page < R2_ORPHAN_MAX_PAGES_PER_RUN; page++) {
    const { listed, restarted } = await listOrphanPage({
      bucket,
      kv,
      cursor,
      allowStaleCursorRetry: page === 0 && cursor !== undefined,
    });
    const pageCursor = restarted ? undefined : cursor;

    pagesWalked += 1;

    const orphans = await findOrphanKeys(
      listed.objects
        .filter((object) => object.uploaded < oldestSweepable)
        .map((object) => object.key),
    );

    // The cap has to cut inside the page, not after every orphan on it is already gone.
    const { deletedCount: deletedOnPage, hitBudget } = await deleteOrphansWithinBudget({
      bucket,
      orphans,
      budget: R2_ORPHAN_MAX_DELETES_PER_RUN - deletedCount,
    });

    deletedCount += deletedOnPage;

    if (hitBudget) {
      // Park the start of this page, not its end: the keys deleted above are gone, so re-listing
      // the same page next run is idempotent and gives the orphans it still holds their turn.
      await saveOrphanCursor({ kv, cursor: pageCursor });
      stoppedBy = "delete cap";
      break;
    }

    if (!listed.truncated) {
      await saveOrphanCursor({ kv, cursor: undefined });
      stoppedBy = "completed walk";
      break;
    }

    cursor = listed.cursor;
    await saveOrphanCursor({ kv, cursor });
  }

  console.info(
    `purgeOrphanedR2Objects: run finished at ${stoppedBy}`,
    { deletedCount, pagesWalked },
  );

  return deletedCount;
}
