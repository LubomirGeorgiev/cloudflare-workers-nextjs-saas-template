import "server-only";

import { and, asc, eq, gt, isNull, type SQL } from "drizzle-orm";

import { getDB } from "@/db";
import { heartbeatCheckTable, type HeartbeatCheck } from "@/db/schema";
import { recordAdminAlertOrThrow } from "@/lib/admin-alerts/record-admin-alert";
import {
  HEARTBEAT_PING_STATUSES,
  selectDueMissedChecks,
  selectHeartbeatFailedAlert,
  selectHeartbeatMissedAlert,
  selectHeartbeatRecoveredAlert,
  selectMissedIncidentStart,
  selectRecoveredIncidentStart,
  type HeartbeatPingStatus,
} from "@/lib/heartbeats/heartbeat-rules";
import { mapInBatches } from "@/utils/map-in-batches";

// The heartbeat service: the ping write and the missed sweep. The rules are in `heartbeat-rules.ts`.
// Each ping and sweep write matches the `updateCounter` that the caller read, so a ping, the sweep,
// and an admin edit cannot overwrite each other. Only `endIncident` matches the incident instead.

// The checks that the sweep reads in one query.
const SWEEP_READ_PAGE_SIZE = 100;
// Concurrent check writes in the sweep. Each one is one alert upsert and one D1 update.
const SWEEP_WRITE_BATCH_SIZE = 10;
// A ping reads again when another write changed the check first. More conflicts answer 500, so
// `curl --retry` sends the ping again.
const PING_WRITE_ATTEMPTS = 3;
const PING_CONFLICT_MESSAGE = "The heartbeat check changed during the ping";

export const HEARTBEAT_PING_RESULTS = {
  RECEIVED: "received",
  NOT_FOUND: "not_found",
} as const;

/**
 * Records one ping of the check `name` from the API key `keyId`. An unknown name and a check of
 * another key give the same `not_found`, so a key cannot find the names of other checks. A paused
 * check stores the ping and records no alert.
 */
export async function recordHeartbeatPing({
  name,
  keyId,
  status,
  exitCode,
  now = new Date(),
}: {
  name: string;
  keyId: string;
  status: HeartbeatPingStatus;
  exitCode: number | null;
  now?: Date;
}): Promise<HeartbeatPingResult> {
  for (let attempt = 0; attempt < PING_WRITE_ATTEMPTS; attempt++) {
    const [check] = await getDB()
      .select()
      .from(heartbeatCheckTable)
      .where(eq(heartbeatCheckTable.name, name))
      .limit(1);

    if (!check || check.apiKeyId !== keyId) {
      return HEARTBEAT_PING_RESULTS.NOT_FOUND;
    }

    if (await applyPing({ check, status, exitCode, now })) {
      return HEARTBEAT_PING_RESULTS.RECEIVED;
    }
  }

  throw new Error(PING_CONFLICT_MESSAGE);
}

/**
 * Records `heartbeat_missed` for each check that `selectDueMissedChecks` returns, then sets
 * `missedAt`. The alert comes first: when its write fails, `missedAt` stays null and the next sweep
 * tries again with the same incident start. A repeat only adds to the count of the same row.
 */
export async function runHeartbeatSweep({ now }: { now: Date }): Promise<void> {
  let afterId: string | null = null;
  let page: HeartbeatCheck[];

  do {
    page = await getDB()
      .select()
      .from(heartbeatCheckTable)
      .where(afterId === null ? undefined : gt(heartbeatCheckTable.id, afterId))
      .orderBy(asc(heartbeatCheckTable.id))
      .limit(SWEEP_READ_PAGE_SIZE);
    afterId = page.at(-1)?.id ?? null;

    await mapInBatches({
      items: selectDueMissedChecks({ checks: page, now }),
      batchSize: SWEEP_WRITE_BATCH_SIZE,
      fn: (check) => markCheckMissed({ check, now }),
    });
  } while (page.length === SWEEP_READ_PAGE_SIZE);
}

async function markCheckMissed({ check, now }: { check: HeartbeatCheck; now: Date }): Promise<void> {
  const missedAt = selectMissedIncidentStart(check);

  await recordAdminAlertOrThrow(selectHeartbeatMissedAlert({ check, missedAt }));
  // A lost guard means that a ping or an edit came first. The next sweep reads the check again.
  await updateCheck({ check, values: { missedAt, updatedAt: now } });
}

/**
 * Resolves false when another write changed the check after the caller read it. Every path writes
 * the check first, with the version guard, and then the alert, so a lost guard records nothing.
 */
async function applyPing({
  check,
  status,
  exitCode,
  now,
}: {
  check: HeartbeatCheck;
  status: HeartbeatPingStatus;
  exitCode: number | null;
  now: Date;
}): Promise<boolean> {
  const ping = { lastPingAt: now, lastStatus: status, lastExitCode: exitCode, updatedAt: now };

  if (check.pausedAt) {
    return updateCheck({ check, values: ping });
  }

  if (status === HEARTBEAT_PING_STATUSES.FAIL) {
    // `failedAt` keeps the start of the incident. When the alert write fails, the 500 makes the
    // sender retry, and the retry records the alert.
    if (!(await updateCheck({ check, values: { ...ping, failedAt: check.failedAt ?? now } }))) {
      return false;
    }

    await recordAdminAlertOrThrow(selectHeartbeatFailedAlert({ check, exitCode }));
    return true;
  }

  const incidentStartedAt = selectRecoveredIncidentStart(check);

  // The incident stays open until its alert is stored, so the retry after a failed alert write finds it.
  if (!(await updateCheck({ check, values: ping }))) {
    return false;
  }

  if (incidentStartedAt) {
    await recordAdminAlertOrThrow(selectHeartbeatRecoveredAlert({ check, incidentStartedAt }));
    await endIncident({ check, pingAt: now });
  }

  return true;
}

// Matches the incident and this ping, not the version: a pause or an edit after the ping must not
// keep it open, but a later ping (a new failure) must.
async function endIncident({
  check,
  pingAt,
}: {
  check: Pick<HeartbeatCheck, "id" | "missedAt" | "failedAt">;
  pingAt: Date;
}): Promise<void> {
  await getDB()
    .update(heartbeatCheckTable)
    .set({ missedAt: null, failedAt: null })
    .where(and(
      eq(heartbeatCheckTable.id, check.id),
      eq(heartbeatCheckTable.lastPingAt, pingAt),
      eq(heartbeatCheckTable.lastStatus, HEARTBEAT_PING_STATUSES.OK),
      check.missedAt ? eq(heartbeatCheckTable.missedAt, check.missedAt) : isNull(heartbeatCheckTable.missedAt),
      check.failedAt ? eq(heartbeatCheckTable.failedAt, check.failedAt) : isNull(heartbeatCheckTable.failedAt),
    ));
}

async function updateCheck({
  check,
  values,
}: {
  check: HeartbeatCheck;
  values: Partial<typeof heartbeatCheckTable.$inferInsert>;
}): Promise<boolean> {
  const updated = await getDB()
    .update(heartbeatCheckTable)
    .set(values)
    .where(isUnchangedCheck(check))
    .returning({ id: heartbeatCheckTable.id });

  return updated.length > 0;
}

// `$onUpdate` adds 1 to `updateCounter` on each write, so a match proves that nothing wrote since the read.
function isUnchangedCheck(check: Pick<HeartbeatCheck, "id" | "updateCounter">): SQL | undefined {
  return and(
    eq(heartbeatCheckTable.id, check.id),
    check.updateCounter === null
      ? isNull(heartbeatCheckTable.updateCounter)
      : eq(heartbeatCheckTable.updateCounter, check.updateCounter),
  );
}

type HeartbeatPingResult = typeof HEARTBEAT_PING_RESULTS[keyof typeof HEARTBEAT_PING_RESULTS];
