/// <reference types="@cloudflare/vitest-plugin/types" />

// A ping and the missed sweep write the check and an alert, and D1 has no transaction across them.
// These tests fail the alert write and check that the retry (the 500, or the next sweep) records it.

import { expect, test, vi } from "vitest";

const { alertWriteHook, failAlertWrite } = vi.hoisted(() => ({
  failAlertWrite: { current: false },
  alertWriteHook: { current: null as null | (() => Promise<void>) },
}));

vi.mock("@/lib/admin-alerts/record-admin-alert", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/admin-alerts/record-admin-alert")>();

  return {
    ...original,
    recordAdminAlertOrThrow: async (params: Parameters<typeof original.recordAdminAlertOrThrow>[0]) => {
      await alertWriteHook.current?.();

      if (failAlertWrite.current) {
        throw new Error(original.STORE_FAILED_MESSAGE);
      }

      return original.recordAdminAlertOrThrow(params);
    },
  };
});

import { and, eq } from "drizzle-orm";

import { getDB } from "@/db";
import { adminAlertTable, heartbeatCheckTable } from "@/db/schema";
import type { AdminAlertKind } from "@/lib/admin-alerts/alert-kinds";
import { HEARTBEAT_PING_STATUSES, selectMissedIncidentStart } from "@/lib/heartbeats/heartbeat-rules";
import { HEARTBEAT_PING_RESULTS, recordHeartbeatPing, runHeartbeatSweep } from "@/lib/heartbeats/heartbeats";
import { uid } from "./helpers/admin-api";

const db = getDB();

vi.spyOn(console, "error").mockImplementation(() => undefined);
vi.spyOn(console, "warn").mockImplementation(() => undefined);

async function seedCheck(values: Partial<typeof heartbeatCheckTable.$inferInsert> = {}) {
  const keyId = uid("akey");
  const name = uid("check");
  const [check] = await db
    .insert(heartbeatCheckTable)
    .values({ name, intervalSeconds: 60, graceSeconds: 60, apiKeyId: keyId, ...values })
    .returning({ id: heartbeatCheckTable.id });

  if (!check) {
    throw new Error("seed check was not stored");
  }

  return { id: check.id, name, keyId };
}

async function readCheck(id: string) {
  const [check] = await db.select().from(heartbeatCheckTable).where(eq(heartbeatCheckTable.id, id));

  return check;
}

async function countAlerts({ kind, subjectId }: { kind: AdminAlertKind; subjectId: string }): Promise<number> {
  const rows = await db
    .select({ id: adminAlertTable.id })
    .from(adminAlertTable)
    .where(and(eq(adminAlertTable.kind, kind), eq(adminAlertTable.subjectId, subjectId)));

  return rows.length;
}

test("a recovery whose alert write fails keeps the incident, so the retry records it", async () => {
  const missedAt = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
  const check = await seedCheck({ missedAt });
  const ping = { name: check.name, keyId: check.keyId, status: HEARTBEAT_PING_STATUSES.OK, exitCode: null };

  failAlertWrite.current = true;
  await expect(recordHeartbeatPing(ping)).rejects.toThrow();
  failAlertWrite.current = false;

  expect((await readCheck(check.id))?.missedAt).toEqual(missedAt);

  expect(await recordHeartbeatPing(ping)).toBe(HEARTBEAT_PING_RESULTS.RECEIVED);
  expect(await countAlerts({ kind: "heartbeat_recovered", subjectId: check.id })).toBe(1);
  expect((await readCheck(check.id))?.missedAt).toBeNull();
});

test("a failed run whose alert write fails keeps the failed state, so the retry records it", async () => {
  const check = await seedCheck();
  const ping = { name: check.name, keyId: check.keyId, status: HEARTBEAT_PING_STATUSES.FAIL, exitCode: 3 };

  failAlertWrite.current = true;
  await expect(recordHeartbeatPing(ping)).rejects.toThrow();
  failAlertWrite.current = false;

  const failedAt = (await readCheck(check.id))?.failedAt;
  expect(failedAt).toBeInstanceOf(Date);
  expect(await countAlerts({ kind: "heartbeat_failed", subjectId: check.id })).toBe(0);

  expect(await recordHeartbeatPing(ping)).toBe(HEARTBEAT_PING_RESULTS.RECEIVED);
  expect(await countAlerts({ kind: "heartbeat_failed", subjectId: check.id })).toBe(1);
  expect((await readCheck(check.id))?.failedAt).toEqual(failedAt);
});

test("a missed sweep whose alert write fails leaves the check unclaimed, so the next sweep records it", async () => {
  const check = await seedCheck({ createdAt: new Date(Date.now() - 10 * 60_000) });

  failAlertWrite.current = true;
  await expect(runHeartbeatSweep({ now: new Date() })).rejects.toThrow();
  failAlertWrite.current = false;

  expect((await readCheck(check.id))?.missedAt).toBeNull();
  expect(await countAlerts({ kind: "heartbeat_missed", subjectId: check.id })).toBe(0);

  await runHeartbeatSweep({ now: new Date() });

  const stored = await readCheck(check.id);

  expect(stored?.missedAt).toEqual(stored ? selectMissedIncidentStart(stored) : undefined);
  expect(await countAlerts({ kind: "heartbeat_missed", subjectId: check.id })).toBe(1);
});

// A ping that loses the version guard returns before the alert, so a pause cannot leave a recovery behind.
test("a recovery records its alert only after the version-guarded ping write", async () => {
  const missedAt = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
  const check = await seedCheck({ missedAt });
  const pingAt = new Date(Math.floor(Date.now() / 1000) * 1000);
  const seenAtAlertWrite: (Date | null | undefined)[] = [];

  alertWriteHook.current = async () => {
    seenAtAlertWrite.push((await readCheck(check.id))?.lastPingAt);
  };

  try {
    await recordHeartbeatPing({ name: check.name, keyId: check.keyId, status: HEARTBEAT_PING_STATUSES.OK, exitCode: null, now: pingAt });
  } finally {
    alertWriteHook.current = null;
  }

  expect(seenAtAlertWrite).toEqual([pingAt]);
  expect(await readCheck(check.id)).toMatchObject({ missedAt: null, failedAt: null, lastPingAt: pingAt });
});

// The recovery ends the incident after its alert write, so a failure that lands in that gap must stay.
test("a failed ping during a recovery alert write keeps the failure open", async () => {
  const failedAt = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
  const check = await seedCheck({ failedAt });
  const okAt = new Date(failedAt.getTime() + 30_000);
  const failAt = new Date(okAt.getTime() + 1_000);
  const ping = { name: check.name, keyId: check.keyId, exitCode: null };

  alertWriteHook.current = async () => {
    alertWriteHook.current = null;
    await recordHeartbeatPing({ ...ping, status: HEARTBEAT_PING_STATUSES.FAIL, now: failAt });
  };

  try {
    await recordHeartbeatPing({ ...ping, status: HEARTBEAT_PING_STATUSES.OK, now: okAt });
  } finally {
    alertWriteHook.current = null;
  }

  expect(await readCheck(check.id)).toMatchObject({
    failedAt,
    lastStatus: HEARTBEAT_PING_STATUSES.FAIL,
    lastPingAt: failAt,
  });
});
