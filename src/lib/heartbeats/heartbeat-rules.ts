import { ADMIN_ALERT_DEDUPE_WINDOWS } from "@/lib/admin-alerts/alert-rules";
import { INGEST_CODE_PATTERN } from "@/lib/admin-alerts/external-alert-rules";
import type { RecordAdminAlertParams } from "@/lib/admin-alerts/record-admin-alert";

// The heartbeat rules. A check expects one ping per interval, and the grace time is the extra
// wait before the 5-minute cron records `heartbeat_missed`. A check with no ping counts from
// `createdAt`, and a resumed check counts from `resumedAt`.

// The same rule as an alert code. The name is one segment of the ping URL.
export const HEARTBEAT_NAME_PATTERN = INGEST_CODE_PATTERN;
export const HEARTBEAT_INTERVAL_MIN_SECONDS = 60;
export const HEARTBEAT_INTERVAL_MAX_SECONDS = 31 * 24 * 60 * 60;
export const HEARTBEAT_GRACE_MIN_SECONDS = 60;
export const HEARTBEAT_GRACE_MAX_SECONDS = 7 * 24 * 60 * 60;
// The create insert refuses more. The sweep reads in pages, so it also covers rows above a lowered cap.
export const HEARTBEAT_CHECKS_MAX = 200;

/** The status of the last ping. A ping with no body is `ok`. */
export const HEARTBEAT_PING_STATUSES = {
  OK: "ok",
  FAIL: "fail",
} as const;

export const HEARTBEAT_STATES = {
  NEVER: "never",
  UP: "up",
  LATE: "late",
  MISSED: "missed",
  FAILED: "failed",
  PAUSED: "paused",
} as const;

const MS_PER_SECOND = 1000;
const OCCURRENCE_SEPARATOR = ":";

/**
 * The state that the admin page shows. A stored `missedAt` or `failedAt` wins over the clock, so
 * the page and the alert agree. A check past its deadline shows `missed` before the cron runs.
 */
export function selectHeartbeatState({ check, now }: { check: HeartbeatCheckTiming; now: Date }): HeartbeatState {
  if (check.pausedAt) {
    return HEARTBEAT_STATES.PAUSED;
  }

  if (check.missedAt) {
    return HEARTBEAT_STATES.MISSED;
  }

  if (check.failedAt) {
    return HEARTBEAT_STATES.FAILED;
  }

  if (now > selectHeartbeatDeadline(check)) {
    return HEARTBEAT_STATES.MISSED;
  }

  if (!check.lastPingAt) {
    return HEARTBEAT_STATES.NEVER;
  }

  const elapsedMs = now.getTime() - selectClockStartMs(check);

  return elapsedMs <= check.intervalSeconds * MS_PER_SECOND ? HEARTBEAT_STATES.UP : HEARTBEAT_STATES.LATE;
}

/**
 * The number of checks that the admin page shows as missed or failed. The sidebar badge counts
 * these, so it agrees with the page before the cron records the alert.
 */
export function selectDownHeartbeatCount({ checks, now }: { checks: readonly HeartbeatCheckTiming[]; now: Date }): number {
  return checks.filter((check) => {
    const state = selectHeartbeatState({ check, now });

    return state === HEARTBEAT_STATES.MISSED || state === HEARTBEAT_STATES.FAILED;
  }).length;
}

/** The checks for which the cron must record `heartbeat_missed` now: active, not yet missed, and late. */
export function selectDueMissedChecks<Check extends HeartbeatCheckTiming>({
  checks,
  now,
}: {
  checks: readonly Check[];
  now: Date;
}): Check[] {
  return checks.filter((check) => !check.pausedAt && !check.missedAt && now > selectHeartbeatDeadline(check));
}

/**
 * The last moment that a ping is in time: the start of the clock plus interval and grace. The clock
 * starts at the last ping, or `createdAt`, or the last resume when that is later.
 */
export function selectHeartbeatDeadline(check: HeartbeatCheckTiming): Date {
  return new Date(selectClockStartMs(check) + (check.intervalSeconds + check.graceSeconds) * MS_PER_SECOND);
}

/**
 * The start of the missed incident: the deadline, in whole seconds as D1 stores it. A sweep that
 * retries after a failed alert write then builds the same occurrence id.
 */
export function selectMissedIncidentStart(check: HeartbeatCheckTiming): Date {
  return new Date(Math.floor(selectHeartbeatDeadline(check).getTime() / MS_PER_SECOND) * MS_PER_SECOND);
}

/**
 * The start of the incident that an `ok` ping ends, or null when the check is not missed or
 * failed. A missed incident wins, because its alert is the one that stays unread.
 */
export function selectRecoveredIncidentStart(check: Pick<HeartbeatCheckTiming, "missedAt" | "failedAt">): Date | null {
  return check.missedAt ?? check.failedAt;
}

/** Each missed incident gets its own row and its own push. */
export function selectHeartbeatMissedAlert({
  check,
  missedAt,
}: {
  check: HeartbeatCheckIdentity;
  missedAt: Date;
}): RecordAdminAlertParams {
  return {
    kind: "heartbeat_missed",
    subjectId: check.id,
    occurrenceId: buildHeartbeatIncidentId({ checkId: check.id, startedAt: missedAt }),
    details: { check: check.name },
  };
}

/** One row a day for each check, so a job that fails on every run does not flood the list. */
export function selectHeartbeatFailedAlert({
  check,
  exitCode,
}: {
  check: HeartbeatCheckIdentity;
  exitCode: number | null;
}): RecordAdminAlertParams {
  return {
    kind: "heartbeat_failed",
    subjectId: check.id,
    occurrenceId: check.id,
    details: exitCode === null ? { check: check.name } : { check: check.name, exitCode },
    dedupeWindow: ADMIN_ALERT_DEDUPE_WINDOWS.DAY,
  };
}

/** Keyed on the start of the incident that ended, from `selectRecoveredIncidentStart`. */
export function selectHeartbeatRecoveredAlert({
  check,
  incidentStartedAt,
}: {
  check: HeartbeatCheckIdentity;
  incidentStartedAt: Date;
}): RecordAdminAlertParams {
  return {
    kind: "heartbeat_recovered",
    subjectId: check.id,
    occurrenceId: buildHeartbeatIncidentId({ checkId: check.id, startedAt: incidentStartedAt }),
    details: { check: check.name },
  };
}

function selectClockStartMs(check: HeartbeatCheckTiming): number {
  const lastPingOrCreatedMs = (check.lastPingAt ?? check.createdAt).getTime();

  return Math.max(lastPingOrCreatedMs, check.resumedAt?.getTime() ?? lastPingOrCreatedMs);
}

function buildHeartbeatIncidentId({ checkId, startedAt }: { checkId: string; startedAt: Date }): string {
  return [checkId, String(startedAt.getTime())].join(OCCURRENCE_SEPARATOR);
}

export type HeartbeatPingStatus = typeof HEARTBEAT_PING_STATUSES[keyof typeof HEARTBEAT_PING_STATUSES];
export type HeartbeatState = typeof HEARTBEAT_STATES[keyof typeof HEARTBEAT_STATES];

export interface HeartbeatCheckTiming {
  intervalSeconds: number;
  graceSeconds: number;
  createdAt: Date;
  lastPingAt: Date | null;
  /** Null = not in the missed state. */
  missedAt: Date | null;
  /** Null = not in the failed state. Set by a `fail` ping, cleared by an `ok` ping. */
  failedAt: Date | null;
  pausedAt: Date | null;
  /** The last resume. A paused check has no clock, so it restarts here. */
  resumedAt: Date | null;
}

interface HeartbeatCheckIdentity {
  id: string;
  name: string;
}
