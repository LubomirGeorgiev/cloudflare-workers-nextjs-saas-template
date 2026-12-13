import "server-only";

import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { cache } from "react";

import { getDB } from "@/db";
import { apiKeyTable, heartbeatCheckTable, type HeartbeatCheck } from "@/db/schema";
import { ActionError } from "@/lib/action-error";
import { listAdminApiKeys } from "@/lib/admin/admin-api-keys";
import { ADMIN_ALERTS_INGEST_SCOPE, isIngestOnlyScopes } from "@/lib/api/admin-scopes";
import type { ApiKeySummary } from "@/lib/api-keys/api-keys";
import { isLiveApiKey } from "@/lib/api-keys/liveness";
import { didInsert, isUniqueConstraintError, toUnixSeconds } from "@/lib/teams/team-writes";
import { HEARTBEAT_CHECKS_MAX, selectDownHeartbeatCount } from "@/lib/heartbeats/heartbeat-rules";
import type {
  CreateHeartbeatCheckSchema,
  HeartbeatCheckIdSchema,
  SetHeartbeatCheckPausedSchema,
  UpdateHeartbeatCheckSchema,
} from "@/schemas/admin-heartbeats.schema";
import { formatApiKeyHint } from "@/utils/api-key-format";
import { requireAdmin } from "@/utils/auth";
import { createRandomId } from "@/utils/random-token";

// Staff management of heartbeat checks for `/admin/heartbeats`. Each function checks the admin
// role itself. The ping and the missed sweep are in `heartbeats.ts`.

const NAME_TAKEN_DETAIL = "A check with this name already exists. Pick another name.";
const CHECK_NOT_FOUND_DETAIL = "No heartbeat check exists with that id.";
const CAP_REACHED_DETAIL = `You can have at most ${HEARTBEAT_CHECKS_MAX} heartbeat checks. Delete one first.`;
const KEY_NOT_ALLOWED_DETAIL =
  `Pick one of your live internal API keys whose only scope is ${ADMIN_ALERTS_INGEST_SCOPE}.`;

/** Every check, by name, with the name of its key. A key that is gone or not live shows as such. */
export async function listHeartbeatChecks({ now = new Date() }: { now?: Date } = {}): Promise<HeartbeatCheckListItem[]> {
  await requireAdmin();

  const rows = await getDB()
    .select({
      check: heartbeatCheckTable,
      keyName: apiKeyTable.name,
      isKeyLive: sql<number>`(${apiKeyTable.id} IS NOT NULL AND ${isLiveApiKey({ now })})`.mapWith(Boolean),
    })
    .from(heartbeatCheckTable)
    .leftJoin(apiKeyTable, eq(apiKeyTable.id, heartbeatCheckTable.apiKeyId))
    .orderBy(asc(heartbeatCheckTable.name))
    .limit(HEARTBEAT_CHECKS_MAX);

  return rows.map(({ check, keyName, isKeyLive }) => ({ ...check, keyName, isKeyLive: Boolean(isKeyLive) }));
}

/** The number of missed or failed checks, for the admin sidebar badge. */
export const countDownHeartbeatChecks = cache(async (): Promise<number> => {
  await requireAdmin();

  const checks = await getDB()
    .select({
      intervalSeconds: heartbeatCheckTable.intervalSeconds,
      graceSeconds: heartbeatCheckTable.graceSeconds,
      createdAt: heartbeatCheckTable.createdAt,
      lastPingAt: heartbeatCheckTable.lastPingAt,
      missedAt: heartbeatCheckTable.missedAt,
      failedAt: heartbeatCheckTable.failedAt,
      pausedAt: heartbeatCheckTable.pausedAt,
      resumedAt: heartbeatCheckTable.resumedAt,
    })
    .from(heartbeatCheckTable)
    .limit(HEARTBEAT_CHECKS_MAX);

  return selectDownHeartbeatCount({ checks, now: new Date() });
});

/** The keys that the picker offers, from `listPingKeys`. */
export async function listIngestKeyOptions(): Promise<IngestKeyOption[]> {
  return (await listPingKeys()).map((key) => ({
    id: key.id,
    name: key.name,
    keyHint: formatApiKeyHint({ keyPrefix: key.keyPrefix, last4: key.last4 }),
  }));
}

/** The cap is in the insert, so two concurrent creates cannot both pass it. */
export async function createHeartbeatCheck(
  input: CreateHeartbeatCheckSchema,
): Promise<{ id: string }> {
  await requireAdmin();
  await assertPingKeyAllowed(input.apiKeyId);

  const id = `hbc_${createRandomId()}`;
  const nowSec = toUnixSeconds(new Date());
  const result = await writeOrRefuseTakenName(() => getDB().$client
    .prepare(
      `INSERT INTO heartbeat_check
         ("id", "createdAt", "updatedAt", "updateCounter", "name", "intervalSeconds", "graceSeconds", "apiKeyId")
       SELECT ?, ?, ?, 0, ?, ?, ?, ?
       WHERE (SELECT COUNT(*) FROM heartbeat_check) < ?`,
    )
    .bind(id, nowSec, nowSec, input.name, input.intervalSeconds, input.graceSeconds, input.apiKeyId, HEARTBEAT_CHECKS_MAX)
    .run());

  if (!didInsert(result)) {
    throw new ActionError("CONFLICT", CAP_REACHED_DETAIL);
  }

  return { id };
}

/** A key that the check already has stays allowed, so staff can edit a check of another admin. */
export async function updateHeartbeatCheck(
  input: UpdateHeartbeatCheckSchema,
): Promise<void> {
  await requireAdmin();
  const check = await getCheckOrThrow(input.checkId);

  if (input.apiKeyId !== check.apiKeyId) {
    await assertPingKeyAllowed(input.apiKeyId);
  }

  await writeOrRefuseTakenName(() => getDB()
    .update(heartbeatCheckTable)
    .set({
      name: input.name,
      intervalSeconds: input.intervalSeconds,
      graceSeconds: input.graceSeconds,
      apiKeyId: input.apiKeyId,
    })
    .where(eq(heartbeatCheckTable.id, check.id)));
}

/**
 * A pause stops the missed alerts and keeps the pings. A resume restarts the clock at the resume
 * (`selectHeartbeatDeadline`), so the check is not missed for the time it was paused. A pause of a
 * paused check, or a resume of an active one, changes nothing.
 */
export async function setHeartbeatCheckPaused({
  checkId,
  paused,
  now = new Date(),
}: SetHeartbeatCheckPausedSchema & { now?: Date }): Promise<void> {
  await requireAdmin();
  await getCheckOrThrow(checkId);

  await getDB()
    .update(heartbeatCheckTable)
    .set(paused ? { pausedAt: now } : { pausedAt: null, resumedAt: now })
    .where(and(
      eq(heartbeatCheckTable.id, checkId),
      paused ? isNull(heartbeatCheckTable.pausedAt) : isNotNull(heartbeatCheckTable.pausedAt),
    ));
}

/** The alerts of the check stay. Their link opens the heartbeats page. */
export async function deleteHeartbeatCheck({
  checkId,
}: HeartbeatCheckIdSchema): Promise<void> {
  await requireAdmin();

  const deleted = await getDB()
    .delete(heartbeatCheckTable)
    .where(eq(heartbeatCheckTable.id, checkId))
    .returning({ id: heartbeatCheckTable.id });

  if (deleted.length === 0) {
    throw new ActionError("NOT_FOUND", CHECK_NOT_FOUND_DETAIL);
  }
}

async function getCheckOrThrow(checkId: string): Promise<HeartbeatCheck> {
  const [check] = await getDB()
    .select()
    .from(heartbeatCheckTable)
    .where(eq(heartbeatCheckTable.id, checkId))
    .limit(1);

  if (!check) {
    throw new ActionError("NOT_FOUND", CHECK_NOT_FOUND_DETAIL);
  }

  return check;
}

async function assertPingKeyAllowed(apiKeyId: string): Promise<void> {
  if (!(await listPingKeys()).some((key) => key.id === apiKeyId)) {
    throw new ActionError("INPUT_PARSE_ERROR", KEY_NOT_ALLOWED_DETAIL);
  }
}

/**
 * The keys that may ping a check: the caller's own live personal keys with only the ingest scope.
 * The picker and the create and edit rule both read this, so they cannot disagree.
 */
async function listPingKeys(): Promise<ApiKeySummary[]> {
  return (await listAdminApiKeys()).filter((key) => isIngestOnlyScopes(key.scopes));
}

// `heartbeat_check_name_unique` enforces the rule against a concurrent write too.
async function writeOrRefuseTakenName<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new ActionError("CONFLICT", NAME_TAKEN_DETAIL);
    }

    throw error;
  }
}

interface HeartbeatCheckListItem extends HeartbeatCheck {
  /** Null when the key is gone. */
  keyName: string | null;
  /** False when the key is gone, revoked, or expired: no ping can reach the check. */
  isKeyLive: boolean;
}

interface IngestKeyOption {
  id: string;
  name: string;
  keyHint: string;
}
