import "server-only";

import { gt, isNull, not, sql, type SQL } from "drizzle-orm";

import { apiKeyTable } from "@/db/schema";

/**
 * `table` defaults to the real one for a plain `db.select()`. The relational query builder aliases
 * the root table, so a `where: { RAW: ... }` there must pass the instance its callback hands over.
 */
interface ApiKeyLivenessParams {
  now: Date;
  table?: typeof apiKeyTable;
}

/** `isLiveApiKey` as raw SQL, for the limit check inside the INSERT. `liveness.test.ts` compares them. */
export const LIVE_API_KEY_SQL =
  `(("revokedAt" IS NULL) AND (("expiresAt" IS NULL) OR "expiresAt" > ?))`;

/**
 * A key is live when it is not revoked and not expired. Every listing, count, and limit check uses
 * this. Pass the same `now` to both halves of one decision.
 */
export function isLiveApiKey({ now, table = apiKeyTable }: ApiKeyLivenessParams): SQL {
  return sql`(${isNull(table.revokedAt)} and (${isNull(table.expiresAt)} or ${gt(table.expiresAt, now)}))`;
}

/**
 * The exact negation of `isLiveApiKey`: the keys that the retention sweep deletes. A row that is
 * neither live nor dead would stay in D1 forever.
 */
export function isDeadApiKey(params: ApiKeyLivenessParams): SQL {
  return not(isLiveApiKey(params));
}
