import "server-only";

import { and, inArray } from "drizzle-orm";

import { getDB } from "@/db";
import { apiKeyTable } from "@/db/schema";
import { isDeadApiKey } from "@/lib/api-keys/liveness";
import { chunk } from "@/utils/chunk";
import { deleteApiKeyCache } from "@/utils/kv-api-key";
import { mapInBatches } from "@/utils/map-in-batches";

/**
 * Deletes API keys for an owner revoke, a ban, a role demotion, and the retention sweep. It checks
 * no access, so call it only after an access check.
 */

/** D1 caps bound parameters at SQLite's 100 per statement, and one key id costs one. */
const DELETE_ID_CHUNK_SIZE = 50;

/** KV purges in flight at once. Each one costs a subrequest against the Worker's own budget. */
const CACHE_PURGE_BATCH_SIZE = 25;

/**
 * Per chunk: set `revokedAt`, delete the rows, then drop the KV snapshots. Set `revokedAt` first,
 * so the retention sweep still finds a chunk whose DELETE fails. Runs every chunk, rethrows the
 * first error, and returns the number of rows deleted.
 */
export async function deleteApiKeysByIds({
  ids,
  onlyDeadAt,
}: {
  ids: readonly string[];
  /**
   * Delete a key only if it is dead now. Both statements check this again, so a key that became
   * live after the sweep's SELECT is kept.
   */
  onlyDeadAt?: Date | undefined;
}): Promise<number> {
  if (ids.length === 0) {
    return 0;
  }

  const db = getDB();
  const isDead = onlyDeadAt ? isDeadApiKey({ now: onlyDeadAt }) : undefined;
  let deletedCount = 0;
  let failure: unknown;

  for (const batch of chunk({ items: ids, size: DELETE_ID_CHUNK_SIZE })) {
    // A stamped row stays dead under `isDead`, so the DELETE below still matches it.
    const where = and(inArray(apiKeyTable.id, batch), isDead);

    try {
      await db.update(apiKeyTable).set({ revokedAt: new Date() }).where(where);

      const deleted = await db
        .delete(apiKeyTable)
        .where(where)
        .returning({ keyHash: apiKeyTable.keyHash });

      deletedCount += deleted.length;

      await mapInBatches({
        items: deleted,
        batchSize: CACHE_PURGE_BATCH_SIZE,
        fn: ({ keyHash }) => deleteApiKeyCache({ keyHash }),
      });
    } catch (error) {
      failure ??= error;
    }
  }

  if (failure !== undefined) {
    throw new Error("API key chunk deletion failed", { cause: failure });
  }

  return deletedCount;
}
