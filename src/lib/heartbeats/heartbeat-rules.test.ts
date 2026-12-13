import { describe, expect, test } from "vitest";

import { ADMIN_ALERT_DEDUPE_WINDOWS, buildAlertDedupeKey } from "@/lib/admin-alerts/alert-rules";
import {
  HEARTBEAT_STATES,
  selectDownHeartbeatCount,
  selectDueMissedChecks,
  selectHeartbeatDeadline,
  selectHeartbeatFailedAlert,
  selectHeartbeatMissedAlert,
  selectHeartbeatRecoveredAlert,
  selectHeartbeatState,
  selectMissedIncidentStart,
  selectRecoveredIncidentStart,
  type HeartbeatCheckTiming,
} from "@/lib/heartbeats/heartbeat-rules";

const CREATED_AT = new Date("2026-12-01T00:00:00.000Z");
const INTERVAL_SECONDS = 3600;
const GRACE_SECONDS = 600;
const CHECK = { id: "hbc_1", name: "nightly-backup" };

function check(overrides: Partial<HeartbeatCheckTiming> = {}): HeartbeatCheckTiming {
  return {
    intervalSeconds: INTERVAL_SECONDS,
    graceSeconds: GRACE_SECONDS,
    createdAt: CREATED_AT,
    lastPingAt: null,
    missedAt: null,
    failedAt: null,
    pausedAt: null,
    resumedAt: null,
    ...overrides,
  };
}

function after(start: Date, seconds: number): Date {
  return new Date(start.getTime() + seconds * 1000);
}

const PINGED_AT = after(CREATED_AT, 7200);

describe("selectHeartbeatState", () => {
  test("a check with no ping is never inside its first window, and missed after it", () => {
    expect(selectHeartbeatState({ check: check(), now: after(CREATED_AT, 1) })).toBe(HEARTBEAT_STATES.NEVER);
    expect(selectHeartbeatState({ check: check(), now: after(CREATED_AT, INTERVAL_SECONDS + GRACE_SECONDS) }))
      .toBe(HEARTBEAT_STATES.NEVER);
    expect(selectHeartbeatState({ check: check(), now: after(CREATED_AT, INTERVAL_SECONDS + GRACE_SECONDS + 1) }))
      .toBe(HEARTBEAT_STATES.MISSED);
  });

  test("up inside the interval, late inside the grace time, missed after both", () => {
    const pinged = check({ lastPingAt: PINGED_AT });

    expect(selectHeartbeatState({ check: pinged, now: after(PINGED_AT, INTERVAL_SECONDS) })).toBe(HEARTBEAT_STATES.UP);
    expect(selectHeartbeatState({ check: pinged, now: after(PINGED_AT, INTERVAL_SECONDS + 1) }))
      .toBe(HEARTBEAT_STATES.LATE);
    expect(selectHeartbeatState({ check: pinged, now: after(PINGED_AT, INTERVAL_SECONDS + GRACE_SECONDS) }))
      .toBe(HEARTBEAT_STATES.LATE);
    expect(selectHeartbeatState({ check: pinged, now: after(PINGED_AT, INTERVAL_SECONDS + GRACE_SECONDS + 1) }))
      .toBe(HEARTBEAT_STATES.MISSED);
  });

  test("the stored states win over the clock, with paused first", () => {
    const now = after(PINGED_AT, 1);

    expect(selectHeartbeatState({ check: check({ lastPingAt: PINGED_AT, failedAt: PINGED_AT }), now }))
      .toBe(HEARTBEAT_STATES.FAILED);
    expect(selectHeartbeatState({ check: check({ lastPingAt: PINGED_AT, missedAt: now, failedAt: PINGED_AT }), now }))
      .toBe(HEARTBEAT_STATES.MISSED);
    expect(selectHeartbeatState({ check: check({ lastPingAt: PINGED_AT, missedAt: now, pausedAt: now }), now }))
      .toBe(HEARTBEAT_STATES.PAUSED);
    expect(selectHeartbeatState({ check: check({ pausedAt: now }), now: after(CREATED_AT, 999_999) }))
      .toBe(HEARTBEAT_STATES.PAUSED);
  });
});

describe("selectDownHeartbeatCount", () => {
  test("counts the missed and failed checks, by the same state as the page", () => {
    const now = after(PINGED_AT, INTERVAL_SECONDS + GRACE_SECONDS + 1);
    const checks = [
      check({ lastPingAt: PINGED_AT }),
      check({ lastPingAt: now }),
      check({ lastPingAt: now, failedAt: now }),
      check({ lastPingAt: PINGED_AT, pausedAt: now }),
      check({ lastPingAt: after(PINGED_AT, INTERVAL_SECONDS) }),
    ];
    const down = checks.filter((item) =>
      [HEARTBEAT_STATES.MISSED, HEARTBEAT_STATES.FAILED].some((state) => state === selectHeartbeatState({ check: item, now })),
    );

    expect(selectDownHeartbeatCount({ checks, now })).toBe(2);
    expect(down).toHaveLength(2);
    expect(selectDownHeartbeatCount({ checks: [], now })).toBe(0);
  });
});

describe("selectDueMissedChecks", () => {
  test("returns the active checks past their deadline that are not missed yet", () => {
    const now = after(PINGED_AT, INTERVAL_SECONDS + GRACE_SECONDS + 1);
    const due = { ...check({ lastPingAt: PINGED_AT }), id: "due" };
    const neverPinged = { ...check(), id: "never-pinged" };
    const failedAndSilent = { ...check({ lastPingAt: PINGED_AT, failedAt: PINGED_AT }), id: "failed" };
    const inTime = { ...check({ lastPingAt: after(PINGED_AT, 60) }), id: "in-time" };
    const alreadyMissed = { ...check({ lastPingAt: PINGED_AT, missedAt: now }), id: "missed" };
    const paused = { ...check({ lastPingAt: PINGED_AT, pausedAt: PINGED_AT }), id: "paused" };

    const selected = selectDueMissedChecks({
      checks: [due, neverPinged, failedAndSilent, inTime, alreadyMissed, paused],
      now,
    });

    expect(selected.map(({ id }) => id)).toEqual(["due", "never-pinged", "failed"]);
  });

  test("a new check is not due inside its first window", () => {
    const fresh = check({ createdAt: after(CREATED_AT, 7000) });

    expect(selectDueMissedChecks({ checks: [fresh], now: after(CREATED_AT, 7000 + INTERVAL_SECONDS) })).toEqual([]);
  });

  test("agrees with the state selector on every check it returns", () => {
    const now = after(CREATED_AT, 100_000);
    const checks = [check(), check({ lastPingAt: PINGED_AT }), check({ lastPingAt: after(now, -10) })];

    for (const candidate of selectDueMissedChecks({ checks, now })) {
      expect(selectHeartbeatState({ check: candidate, now })).toBe(HEARTBEAT_STATES.MISSED);
    }
  });
});

describe("selectHeartbeatDeadline", () => {
  test("counts from the last ping, or from createdAt before the first ping", () => {
    expect(selectHeartbeatDeadline(check())).toEqual(after(CREATED_AT, INTERVAL_SECONDS + GRACE_SECONDS));
    expect(selectHeartbeatDeadline(check({ lastPingAt: PINGED_AT })))
      .toEqual(after(PINGED_AT, INTERVAL_SECONDS + GRACE_SECONDS));
  });

  test("a resume restarts the clock, and a later ping moves it on", () => {
    const resumedAt = after(PINGED_AT, 999_999);

    expect(selectHeartbeatDeadline(check({ lastPingAt: PINGED_AT, resumedAt })))
      .toEqual(after(resumedAt, INTERVAL_SECONDS + GRACE_SECONDS));
    expect(selectHeartbeatDeadline(check({ resumedAt })))
      .toEqual(after(resumedAt, INTERVAL_SECONDS + GRACE_SECONDS));

    const pingedAfterResume = after(resumedAt, 60);

    expect(selectHeartbeatDeadline(check({ lastPingAt: pingedAfterResume, resumedAt })))
      .toEqual(after(pingedAfterResume, INTERVAL_SECONDS + GRACE_SECONDS));
  });

  test("a resumed check is not due at once, even after a long pause", () => {
    const resumedAt = after(PINGED_AT, 999_999);
    const resumed = check({ lastPingAt: PINGED_AT, resumedAt });

    expect(selectDueMissedChecks({ checks: [resumed], now: after(resumedAt, 1) })).toEqual([]);
    expect(selectHeartbeatState({ check: resumed, now: after(resumedAt, 1) })).not.toBe(HEARTBEAT_STATES.MISSED);
    expect(selectDueMissedChecks({ checks: [resumed], now: after(resumedAt, INTERVAL_SECONDS + GRACE_SECONDS + 1) }))
      .toEqual([resumed]);
  });
});

describe("selectMissedIncidentStart", () => {
  test("is the deadline in whole seconds, so a retry builds the same occurrence id", () => {
    const lastPingAt = new Date(PINGED_AT.getTime() + 999);
    const pinged = check({ lastPingAt });
    const start = selectMissedIncidentStart(pinged);

    expect(start).toEqual(new Date(Math.floor(selectHeartbeatDeadline(pinged).getTime() / 1000) * 1000));
    expect(start.getTime() % 1000).toBe(0);
    expect(start.getTime()).toBeLessThanOrEqual(selectHeartbeatDeadline(pinged).getTime());
  });
});

describe("the heartbeat alerts", () => {
  test("each missed incident gets its own row", () => {
    const first = selectHeartbeatMissedAlert({ check: CHECK, missedAt: PINGED_AT });
    const second = selectHeartbeatMissedAlert({ check: CHECK, missedAt: after(PINGED_AT, 60) });

    expect(first).toMatchObject({ kind: "heartbeat_missed", subjectId: CHECK.id, details: { check: CHECK.name } });
    expect(buildAlertDedupeKey(first)).not.toBe(buildAlertDedupeKey(second));
    expect(first.occurrenceId).toBe(`${CHECK.id}:${PINGED_AT.getTime()}`);
  });

  test("a failed ping makes one row a day for each check, with the exit code", () => {
    const failed = selectHeartbeatFailedAlert({ check: CHECK, exitCode: 2 });

    expect(failed).toMatchObject({
      kind: "heartbeat_failed",
      subjectId: CHECK.id,
      occurrenceId: CHECK.id,
      dedupeWindow: ADMIN_ALERT_DEDUPE_WINDOWS.DAY,
      details: { check: CHECK.name, exitCode: 2 },
    });
    expect(selectHeartbeatFailedAlert({ check: CHECK, exitCode: null }).details).toEqual({ check: CHECK.name });
  });

  test("a recovery uses the incident of the missed or failed state, with the missed one first", () => {
    const missedAt = after(PINGED_AT, 100);
    const failedAt = after(PINGED_AT, 50);

    expect(selectRecoveredIncidentStart({ missedAt, failedAt })).toBe(missedAt);
    expect(selectRecoveredIncidentStart({ missedAt: null, failedAt })).toBe(failedAt);
    expect(selectRecoveredIncidentStart({ missedAt: null, failedAt: null })).toBeNull();

    const recovered = selectHeartbeatRecoveredAlert({ check: CHECK, incidentStartedAt: missedAt });

    expect(recovered).toMatchObject({ kind: "heartbeat_recovered", subjectId: CHECK.id, details: { check: CHECK.name } });
    expect(recovered.occurrenceId).toBe(selectHeartbeatMissedAlert({ check: CHECK, missedAt }).occurrenceId);
  });
});
