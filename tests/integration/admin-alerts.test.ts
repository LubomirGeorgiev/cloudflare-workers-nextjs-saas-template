/// <reference types="@cloudflare/vitest-plugin/types" />

// The admin alert store against a real D1: the upsert on the dedupe key, the list order and its
// cursor, the read marks, and the retention delete. Each test uses its own subject ids, so rows from other tests in
// this file never change what a test asserts.

import { describe, expect, test, vi } from "vitest";
import { and, count, eq, inArray, isNull } from "drizzle-orm";
import type Stripe from "stripe";

import { DAY_IN_MS } from "@/constants";
import { getDB } from "@/db";
import { adminAlertTable } from "@/db/schema";
import {
  ADMIN_ALERT_KINDS,
  ADMIN_ALERT_SEVERITIES,
  type AdminAlertKind,
  type AdminAlertSeverity,
} from "@/lib/admin-alerts/alert-kinds";
import {
  ADMIN_ALERT_DEDUPE_WINDOWS,
  ADMIN_ALERT_LIST_MAX_LIMIT,
  ADMIN_ALERT_LIST_STATES,
  MARK_ADMIN_ALERT_READ_RESULTS,
  READ_ADMIN_ALERT_RETENTION_DAYS,
  UNREAD_WARNING_ADMIN_ALERT_RETENTION_DAYS,
  buildAlertDedupeKey,
} from "@/lib/admin-alerts/alert-rules";
import {
  countUnreadAdminAlerts,
  listAdminAlerts,
  markAdminAlertRead,
  markAllAdminAlertsRead,
} from "@/lib/admin-alerts/admin-alerts";
import { recordAdminAlert } from "@/lib/admin-alerts/record-admin-alert";
import { purgeExpiredAdminAlerts } from "@/lib/maintenance/retention";
import { selectDisputeAlert } from "@/utils/stripe-webhook-alerts";

const db = getDB();
// Whole seconds: the timestamp columns store seconds.
const NOW = new Date("2026-06-01T00:00:00.000Z");
const STAFF_USER_ID = "usr_admin_alert_staff";

const KINDS = Object.keys(ADMIN_ALERT_KINDS) as AdminAlertKind[];
const ERROR_KIND = KINDS.find((kind) => ADMIN_ALERT_KINDS[kind].severity === ADMIN_ALERT_SEVERITIES.ERROR);
const WARNING_KIND = KINDS.find((kind) => ADMIN_ALERT_KINDS[kind].severity === ADMIN_ALERT_SEVERITIES.WARNING);
const [ANY_KIND] = KINDS;

// The store logs one line per alert by design; the tests do not need it on the console.
vi.spyOn(console, "error").mockImplementation(() => undefined);
vi.spyOn(console, "warn").mockImplementation(() => undefined);

let seq = 0;
function uid(prefix: string): string {
  seq += 1;
  return `${prefix}_${Date.now().toString(36)}_${seq}`;
}

function daysBeforeNow(days: number): Date {
  return new Date(NOW.getTime() - days * DAY_IN_MS);
}

async function findAlert({ kind, subjectId }: { kind: AdminAlertKind; subjectId: string }) {
  const [row] = await db
    .select()
    .from(adminAlertTable)
    .where(eq(adminAlertTable.dedupeKey, buildAlertDedupeKey({ kind, subjectId })));

  return row;
}

async function seedAlert({
  kind,
  lastSeenAt,
  read,
}: {
  kind: AdminAlertKind;
  lastSeenAt: Date;
  read: boolean;
}): Promise<string> {
  const subjectId = uid("subj");
  await recordAdminAlert({ kind, subjectId, now: lastSeenAt });
  const row = await findAlert({ kind, subjectId });

  if (!row) {
    throw new Error("seed alert was not stored");
  }

  if (read) {
    await markAdminAlertRead({ alertId: row.id, count: row.count, userId: STAFF_USER_ID, now: lastSeenAt });
  }

  return row.id;
}

describe("recordAdminAlert", () => {
  test("inserts one row, and a repeat adds to the count, replaces details, and reopens it", async () => {
    const kind = ANY_KIND;
    const subjectId = uid("subj");
    const teamId = uid("team");
    const later = new Date(NOW.getTime() + 60_000);

    await recordAdminAlert({ kind, subjectId, teamId, details: { attempts: 1, code: "first" }, now: NOW });

    const inserted = await findAlert({ kind, subjectId });
    expect(inserted).toMatchObject({
      kind,
      severity: ADMIN_ALERT_KINDS[kind].severity,
      subjectType: ADMIN_ALERT_KINDS[kind].subjectType,
      subjectId,
      teamId,
      count: 1,
      firstSeenAt: NOW,
      lastSeenAt: NOW,
      readAt: null,
      details: { attempts: 1, code: "first" },
    });
    expect(inserted?.id).toMatch(/^aal_/);

    const markInserted = () => markAdminAlertRead({
      alertId: inserted?.id ?? "",
      count: 1,
      userId: STAFF_USER_ID,
      now: NOW,
    });
    await expect(markInserted()).resolves.toBe(MARK_ADMIN_ALERT_READ_RESULTS.MARKED);
    await expect(markInserted()).resolves.toBe(MARK_ADMIN_ALERT_READ_RESULTS.ALREADY_READ);

    await recordAdminAlert({ kind, subjectId, details: { attempts: 2 }, now: later });

    const repeated = await findAlert({ kind, subjectId });
    expect(repeated).toMatchObject({
      id: inserted?.id,
      count: 2,
      firstSeenAt: NOW,
      lastSeenAt: later,
      readAt: null,
      readByUserId: null,
      // A repeat without a team id keeps the stored one.
      teamId,
      // The details describe the last occurrence: no key of the first one stays.
      details: { attempts: 2 },
    });

    await recordAdminAlert({ kind, subjectId, now: later });
    expect((await findAlert({ kind, subjectId }))?.details).toEqual({ attempts: 2 });
  });

  test("two disputes of one team give two rows, and a replay of one adds to its count", async () => {
    const teamId = uid("team");
    const dispute = (id: string) => ({ object: "dispute", id, amount: 4900, currency: "usd" }) as Stripe.Dispute;
    const firstDispute = dispute(uid("dp"));

    const record = (item: Stripe.Dispute) => recordAdminAlert({ ...selectDisputeAlert({ dispute: item, teamId }), now: NOW });

    await record(firstDispute);
    await record(dispute(uid("dp")));
    await record(firstDispute);

    const rows = await db
      .select({ count: adminAlertTable.count, details: adminAlertTable.details })
      .from(adminAlertTable)
      .where(eq(adminAlertTable.teamId, teamId));
    expect(rows.map((row) => row.count).sort()).toEqual([1, 2]);
    expect(rows.find((row) => row.count === 2)?.details).toMatchObject({ disputeId: firstDispute.id });
  });

  test("opens a new row for each dedupe window", async () => {
    const kind = ANY_KIND;
    const subjectId = uid("subj");
    const nextDay = new Date(NOW.getTime() + DAY_IN_MS);

    await recordAdminAlert({ kind, subjectId, dedupeWindow: ADMIN_ALERT_DEDUPE_WINDOWS.DAY, now: NOW });
    await recordAdminAlert({ kind, subjectId, dedupeWindow: ADMIN_ALERT_DEDUPE_WINDOWS.DAY, now: nextDay });

    const rows = await db
      .select({ count: adminAlertTable.count })
      .from(adminAlertTable)
      .where(eq(adminAlertTable.subjectId, subjectId));
    expect(rows).toEqual([{ count: 1 }, { count: 1 }]);
  });
});

describe("markAdminAlertRead", () => {
  test("keeps the alert unread when a new occurrence changed its count", async () => {
    const kind = ANY_KIND;
    const subjectId = uid("subj");
    await recordAdminAlert({ kind, subjectId, now: NOW });
    await recordAdminAlert({ kind, subjectId, now: NOW });
    const alertId = (await findAlert({ kind, subjectId }))?.id ?? "";

    await expect(markAdminAlertRead({ alertId, count: 1, userId: STAFF_USER_ID }))
      .resolves.toBe(MARK_ADMIN_ALERT_READ_RESULTS.COUNT_CHANGED);
    expect((await findAlert({ kind, subjectId }))?.readAt).toBeNull();

    await expect(markAdminAlertRead({ alertId, count: 2, userId: STAFF_USER_ID }))
      .resolves.toBe(MARK_ADMIN_ALERT_READ_RESULTS.MARKED);
    await expect(markAdminAlertRead({ alertId: uid("aal_missing"), count: 1, userId: STAFF_USER_ID }))
      .resolves.toBe(MARK_ADMIN_ALERT_READ_RESULTS.NOT_FOUND);
  });
});

describe("listAdminAlerts", () => {
  test("puts unread first, then the newest, and the cursor walks the same order", async () => {
    await seedAlert({ kind: ANY_KIND, lastSeenAt: daysBeforeNow(1), read: true });
    await seedAlert({ kind: ANY_KIND, lastSeenAt: daysBeforeNow(2), read: false });
    await seedAlert({ kind: ANY_KIND, lastSeenAt: daysBeforeNow(3), read: false });

    const { alerts: all } = await listAdminAlerts({
      viewerUserId: STAFF_USER_ID,
      state: ADMIN_ALERT_LIST_STATES.ALL,
      limit: ADMIN_ALERT_LIST_MAX_LIMIT,
    });
    const firstReadIndex = all.findIndex((alert) => alert.readAt !== null);
    const unread = all.slice(0, firstReadIndex);
    expect(unread.every((alert) => alert.readAt === null)).toBe(true);
    expect(all.slice(firstReadIndex).every((alert) => alert.readAt !== null)).toBe(true);
    for (const group of [unread, all.slice(firstReadIndex)]) {
      const times = group.map((alert) => alert.lastSeenAt.getTime());
      expect(times).toEqual([...times].sort((a, b) => b - a));
    }

    const walked: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await listAdminAlerts({ viewerUserId: STAFF_USER_ID, state: ADMIN_ALERT_LIST_STATES.ALL, limit: 1, cursor });
      walked.push(...page.alerts.map((alert) => alert.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(walked).toEqual(all.map((alert) => alert.id));

    const { alerts: readOnly } = await listAdminAlerts({
      viewerUserId: STAFF_USER_ID,
      state: ADMIN_ALERT_LIST_STATES.READ,
      limit: ADMIN_ALERT_LIST_MAX_LIMIT,
    });
    expect(readOnly.length).toBeGreaterThan(0);
    expect(readOnly.every((alert) => alert.readAt !== null)).toBe(true);
    expect(all[0]?.title).toBe(ADMIN_ALERT_KINDS[ANY_KIND].title);
  });

  test.runIf(ERROR_KIND && WARNING_KIND)("marks only one severity read when asked", async () => {
    const errorId = await seedAlert({ kind: ERROR_KIND as AdminAlertKind, lastSeenAt: NOW, read: false });
    const warningId = await seedAlert({ kind: WARNING_KIND as AdminAlertKind, lastSeenAt: NOW, read: false });

    await expect(markAllAdminAlertsRead({ userId: STAFF_USER_ID, target: ADMIN_ALERT_SEVERITIES.ERROR, now: NOW }))
      .resolves.toBeGreaterThanOrEqual(1);

    const rows = await db
      .select({ id: adminAlertTable.id, readAt: adminAlertTable.readAt })
      .from(adminAlertTable)
      .where(inArray(adminAlertTable.id, [errorId, warningId]));
    expect(rows.find((row) => row.id === errorId)?.readAt).toEqual(NOW);
    expect(rows.find((row) => row.id === warningId)?.readAt).toBeNull();
  });

  test("filters on the team", async () => {
    const teamId = uid("team");
    await recordAdminAlert({ kind: ANY_KIND, subjectId: teamId, teamId, now: NOW });
    await seedAlert({ kind: ANY_KIND, lastSeenAt: NOW, read: false });

    const { alerts } = await listAdminAlerts({
      viewerUserId: STAFF_USER_ID,
      teamId,
      state: ADMIN_ALERT_LIST_STATES.ALL,
      limit: ADMIN_ALERT_LIST_MAX_LIMIT,
    });
    expect(alerts.map((alert) => alert.teamId)).toEqual([teamId]);
  });
});

describe("countUnreadAdminAlerts", () => {
  test("counts the unread rows of each severity and their total", async () => {
    await seedAlert({ kind: ANY_KIND, lastSeenAt: NOW, read: false });

    const unreadOf = async (severity: AdminAlertSeverity): Promise<number> => {
      const [row] = await db.select({ value: count() }).from(adminAlertTable).where(and(
        isNull(adminAlertTable.readAt),
        eq(adminAlertTable.severity, severity),
      ));
      return row?.value ?? 0;
    };
    const severities = Object.values(ADMIN_ALERT_SEVERITIES);
    const counts = await Promise.all(severities.map(unreadOf));

    await expect(countUnreadAdminAlerts()).resolves.toEqual({
      total: counts.reduce((sum, value) => sum + value, 0),
      bySeverity: Object.fromEntries(severities.map((severity, index) => [severity, counts[index]])),
    });
  });
});

describe("purgeExpiredAdminAlerts", () => {
  test.runIf(ERROR_KIND && WARNING_KIND)("deletes old read alerts and old unread warnings only", async () => {
    const errorKind = ERROR_KIND as AdminAlertKind;
    const warningKind = WARNING_KIND as AdminAlertKind;
    const expired = await Promise.all([
      seedAlert({ kind: errorKind, lastSeenAt: daysBeforeNow(READ_ADMIN_ALERT_RETENTION_DAYS + 1), read: true }),
      seedAlert({
        kind: warningKind,
        lastSeenAt: daysBeforeNow(UNREAD_WARNING_ADMIN_ALERT_RETENTION_DAYS + 1),
        read: false,
      }),
    ]);
    const kept = await Promise.all([
      seedAlert({ kind: errorKind, lastSeenAt: daysBeforeNow(READ_ADMIN_ALERT_RETENTION_DAYS - 1), read: true }),
      seedAlert({
        kind: warningKind,
        lastSeenAt: daysBeforeNow(UNREAD_WARNING_ADMIN_ALERT_RETENTION_DAYS - 1),
        read: false,
      }),
      // Unread errors stay until staff read them.
      seedAlert({
        kind: errorKind,
        lastSeenAt: daysBeforeNow(UNREAD_WARNING_ADMIN_ALERT_RETENTION_DAYS * 2),
        read: false,
      }),
    ]);

    await expect(purgeExpiredAdminAlerts(NOW)).resolves.toBeGreaterThanOrEqual(expired.length);

    const remaining = await db
      .select({ id: adminAlertTable.id })
      .from(adminAlertTable)
      .where(inArray(adminAlertTable.id, [...expired, ...kept]));
    expect(remaining.map((row) => row.id).sort()).toEqual([...kept].sort());
  });
});
