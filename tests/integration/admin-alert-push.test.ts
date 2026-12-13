/// <reference types="@cloudflare/vitest-plugin/types" />

// The admin alert push job and sweep against a real D1: the device query with the owner role, the
// result batch, the delivery claim on `pushedAt`, and a reopen that needs a new push. The push
// service and the email queue are mocks, so no request leaves the test.

import { beforeEach, describe, expect, test, vi } from "vitest";

const { enqueueAdminAlertPushesMock, sendAdminAlertEmailsMock, sendWebPushMock } = vi.hoisted(() => ({
  enqueueAdminAlertPushesMock: vi.fn(async (__params: { alertIds: readonly string[] }) => undefined),
  sendAdminAlertEmailsMock: vi.fn(async (__params: {
    alertId: string;
    recipients: readonly { userId: string; dedupeKey: string }[];
    title: string;
    summary: string;
  }) => undefined),
  sendWebPushMock: vi.fn(async ({ subscription }: { subscription: { endpoint: string } }) => {
    if (subscription.endpoint.endsWith("/gone")) {
      return { ok: false, gone: true, status: 410, transient: false };
    }

    if (subscription.endpoint.endsWith("/fail")) {
      return { ok: false, gone: false, status: 400, transient: false };
    }

    return { ok: true };
  }),
}));

vi.mock("@/lib/push/web-push", () => ({ isWebPushConfigured: () => true, sendWebPush: sendWebPushMock }));
vi.mock("@/utils/email", () => ({ sendAdminAlertEmails: sendAdminAlertEmailsMock }));
vi.mock("@/lib/scheduler/enqueue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/scheduler/enqueue")>()),
  enqueueAdminAlertPushes: enqueueAdminAlertPushesMock,
}));

import { eq, inArray } from "drizzle-orm";

import { ROLES_ENUM } from "@/app/enums";
import { DAY_IN_MS } from "@/constants";
import { getDB } from "@/db";
import {
  adminAlertTable,
  adminNotificationPreferenceTable,
  pushSubscriptionTable,
  userTable,
} from "@/db/schema";
import { ADMIN_ALERT_KINDS, ADMIN_ALERT_SEVERITIES, type AdminAlertKind } from "@/lib/admin-alerts/alert-kinds";
import { buildAlertDedupeKey } from "@/lib/admin-alerts/alert-rules";
import { markAdminAlertRead } from "@/lib/admin-alerts/admin-alerts";
import { recordAdminAlert } from "@/lib/admin-alerts/record-admin-alert";
import { loadAlertEmailAddress } from "@/lib/push/alert-email-recipients";
import { processAdminAlertPushJob, runAdminAlertPushSweep } from "@/lib/push/alert-push-job";
import { seedAdminPushDevice } from "./helpers/admin-push-device";

const db = getDB();
// Whole seconds: the timestamp columns store seconds.
const NOW = new Date("2026-06-01T00:00:00.000Z");
const MINUTE_IN_MS = 60 * 1000;

const KINDS = Object.keys(ADMIN_ALERT_KINDS) as AdminAlertKind[];
// A kind with a fixed severity: `recordAdminAlert` takes no `severity` for it.
const ERROR_KIND = KINDS.find((kind) =>
  ADMIN_ALERT_KINDS[kind].severity === ADMIN_ALERT_SEVERITIES.ERROR && !("severityFromSender" in ADMIN_ALERT_KINDS[kind])
) as Exclude<AdminAlertKind, "external_alert">;

// The store logs one line per alert by design; the tests do not need it on the console.
vi.spyOn(console, "error").mockImplementation(() => undefined);
vi.spyOn(console, "warn").mockImplementation(() => undefined);

let seq = 0;
function uid(prefix: string): string {
  seq += 1;
  return `${prefix}_${Date.now().toString(36)}_${seq}`;
}

async function seedUser({ role, bannedAt = null }: { role: string; bannedAt?: Date | null }): Promise<string> {
  const id = uid("usr");
  await db.insert(userTable).values({
    id,
    email: `${id}@example.com`,
    emailVerified: NOW,
    role: role as typeof ROLES_ENUM.ADMIN,
    bannedAt,
  });

  return id;
}

async function seedDevice({ userId, path }: { userId: string; path: string }): Promise<string> {
  return seedAdminPushDevice({ userId, endpoint: `https://fcm.googleapis.com/fcm/send/${uid("ep")}/${path}` });
}

async function recordAndFind({ subjectId, now }: { subjectId: string; now: Date }) {
  await recordAdminAlert({ kind: ERROR_KIND, subjectId, now });
  const [row] = await db
    .select()
    .from(adminAlertTable)
    .where(eq(adminAlertTable.dedupeKey, buildAlertDedupeKey({ kind: ERROR_KIND, subjectId })));

  if (!row) {
    throw new Error("alert was not stored");
  }

  return row;
}

// A job as the queue runs it. The version is the enqueue time in whole seconds.
function runJob({
  alertId,
  deliveryVersion = NOW.getTime() / 1000,
  attempts = 1,
}: {
  alertId: string;
  deliveryVersion?: number;
  attempts?: number;
}): Promise<void> {
  return processAdminAlertPushJob({ alertId, deliveryVersion, attempts });
}

async function readAlert(alertId: string) {
  const [row] = await db.select().from(adminAlertTable).where(eq(adminAlertTable.id, alertId));

  return row;
}

function sentEndpoints(): string[] {
  return sendWebPushMock.mock.calls.map(([params]) => params.subscription.endpoint);
}

beforeEach(async () => {
  vi.clearAllMocks();
  await db.delete(pushSubscriptionTable);
  await db.delete(adminNotificationPreferenceTable);
});

describe("processAdminAlertPushJob", () => {
  test("sends to live admin devices, stores each result, and claims pushedAt once", async () => {
    const adminId = await seedUser({ role: ROLES_ENUM.ADMIN });
    const demotedId = await seedUser({ role: ROLES_ENUM.USER });
    const bannedAdminId = await seedUser({ role: ROLES_ENUM.ADMIN, bannedAt: NOW });
    const okId = await seedDevice({ userId: adminId, path: "ok" });
    const goneId = await seedDevice({ userId: adminId, path: "gone" });
    const failedId = await seedDevice({ userId: adminId, path: "fail" });
    await seedDevice({ userId: demotedId, path: "demoted" });
    await seedDevice({ userId: bannedAdminId, path: "banned" });

    const alert = await recordAndFind({ subjectId: uid("subj"), now: NOW });
    expect(alert.pushedAt).toBeNull();
    expect(enqueueAdminAlertPushesMock).toHaveBeenCalledExactlyOnceWith({ alertIds: [alert.id] });

    await runJob({ alertId: alert.id });

    expect(sentEndpoints().map((endpoint) => endpoint.split("/").at(-1)).toSorted()).toEqual(["fail", "gone", "ok"]);
    const devices = await db
      .select()
      .from(pushSubscriptionTable)
      .where(inArray(pushSubscriptionTable.id, [okId, goneId, failedId]));
    const byId = new Map(devices.map((device) => [device.id, device]));
    expect(byId.has(goneId)).toBe(false);
    expect(byId.get(okId)).toMatchObject({ consecutiveFailures: 0, lastSuccessAt: expect.any(Date) });
    expect(byId.get(failedId)).toMatchObject({ consecutiveFailures: 1, lastFailureAt: expect.any(Date) });

    expect((await readAlert(alert.id))?.pushedAt).toEqual(NOW);

    sendWebPushMock.mockClear();
    await runJob({ alertId: alert.id, deliveryVersion: NOW.getTime() / 1000 + 60 });
    expect(sendWebPushMock).not.toHaveBeenCalled();
  });

  test("two concurrent jobs for one occurrence deliver once", async () => {
    const adminId = await seedUser({ role: ROLES_ENUM.ADMIN });
    await seedDevice({ userId: adminId, path: "ok" });
    await db.insert(adminNotificationPreferenceTable).values({ userId: adminId, emailErrorsEnabled: true });
    const alert = await recordAndFind({ subjectId: uid("subj"), now: NOW });
    const versions = [NOW.getTime() / 1000, NOW.getTime() / 1000 + 120];

    await Promise.all(versions.map((deliveryVersion) => runJob({ alertId: alert.id, deliveryVersion })));

    expect(sendWebPushMock).toHaveBeenCalledOnce();
    expect(sendAdminAlertEmailsMock).toHaveBeenCalledOnce();
    expect(versions.map((version) => version * 1000)).toContain((await readAlert(alert.id))?.pushedAt?.getTime());
  });

  test("a retry of an old job leaves a reopened occurrence to the job of the reopen", async () => {
    const adminId = await seedUser({ role: ROLES_ENUM.ADMIN });
    await seedDevice({ userId: adminId, path: "ok" });
    const subjectId = uid("subj");
    const alert = await recordAndFind({ subjectId, now: NOW });
    await runJob({ alertId: alert.id });
    await markAdminAlertRead({ alertId: alert.id, count: alert.count, userId: adminId, now: NOW });
    const reopened = await recordAndFind({ subjectId, now: new Date(NOW.getTime() + MINUTE_IN_MS) });
    expect(reopened.pushedAt).toBeNull();
    sendWebPushMock.mockClear();

    // The old job retries after the reopen: its claim is gone, so it sends nothing.
    await runJob({ alertId: alert.id, attempts: 2 });
    expect(sendWebPushMock).not.toHaveBeenCalled();
    expect((await readAlert(alert.id))?.pushedAt).toBeNull();

    const reopenVersion = (NOW.getTime() + MINUTE_IN_MS) / 1000;
    await runJob({ alertId: alert.id, deliveryVersion: reopenVersion });
    expect(sendWebPushMock).toHaveBeenCalledOnce();
    expect((await readAlert(alert.id))?.pushedAt?.getTime()).toBe(reopenVersion * 1000);
  });

  test("an unread repeat enqueues no job, before or after the delivery, and a repeat after a read does", async () => {
    const adminId = await seedUser({ role: ROLES_ENUM.ADMIN });
    await seedDevice({ userId: adminId, path: "ok" });
    const subjectId = uid("subj");
    const alert = await recordAndFind({ subjectId, now: NOW });
    enqueueAdminAlertPushesMock.mockClear();

    const repeatBeforeDelivery = await recordAndFind({ subjectId, now: new Date(NOW.getTime() + MINUTE_IN_MS) });
    expect(repeatBeforeDelivery.pushedAt).toBeNull();
    expect(enqueueAdminAlertPushesMock).not.toHaveBeenCalled();

    await runJob({ alertId: alert.id });
    sendWebPushMock.mockClear();

    const unreadRepeat = await recordAndFind({ subjectId, now: new Date(NOW.getTime() + 2 * MINUTE_IN_MS) });
    expect(unreadRepeat.pushedAt).toBeInstanceOf(Date);
    expect(enqueueAdminAlertPushesMock).not.toHaveBeenCalled();

    await markAdminAlertRead({ alertId: alert.id, count: unreadRepeat.count, userId: adminId, now: NOW });
    const reopened = await recordAndFind({ subjectId, now: new Date(NOW.getTime() + 3 * MINUTE_IN_MS) });
    expect(reopened.readAt).toBeNull();
    expect(reopened.pushedAt).toBeNull();
    expect(enqueueAdminAlertPushesMock).toHaveBeenCalledExactlyOnceWith({ alertIds: [alert.id] });

    await runJob({ alertId: alert.id, deliveryVersion: NOW.getTime() / 1000 + 180 });
    expect(sendWebPushMock).toHaveBeenCalledOnce();
  });

  test("emails an error alert to opted-in live admins only, by user id", async () => {
    const adminId = await seedUser({ role: ROLES_ENUM.ADMIN });
    const quietAdminId = await seedUser({ role: ROLES_ENUM.ADMIN });
    const demotedId = await seedUser({ role: ROLES_ENUM.USER });
    await db.insert(adminNotificationPreferenceTable).values([
      { userId: adminId, emailErrorsEnabled: true },
      { userId: quietAdminId, emailErrorsEnabled: false },
      { userId: demotedId, emailErrorsEnabled: true },
    ]);
    const alert = await recordAndFind({ subjectId: uid("subj"), now: NOW });

    await runJob({ alertId: alert.id });

    expect(sendAdminAlertEmailsMock).toHaveBeenCalledOnce();
    expect(sendAdminAlertEmailsMock.mock.calls[0]?.[0].recipients.map(({ userId }) => userId)).toEqual([adminId]);
  });

  // The email job calls this at send time, so a change after the enqueue still counts.
  test("the send-time check drops a recipient who was demoted, banned, or opted out", async () => {
    const adminId = await seedUser({ role: ROLES_ENUM.ADMIN });
    await db.insert(adminNotificationPreferenceTable).values({ userId: adminId, emailErrorsEnabled: true });
    await expect(loadAlertEmailAddress(adminId)).resolves.toBe(`${adminId}@example.com`);

    await db.update(adminNotificationPreferenceTable)
      .set({ emailErrorsEnabled: false })
      .where(eq(adminNotificationPreferenceTable.userId, adminId));
    await expect(loadAlertEmailAddress(adminId)).resolves.toBeNull();

    await db.update(adminNotificationPreferenceTable)
      .set({ emailErrorsEnabled: true })
      .where(eq(adminNotificationPreferenceTable.userId, adminId));
    await db.update(userTable).set({ role: ROLES_ENUM.USER }).where(eq(userTable.id, adminId));
    await expect(loadAlertEmailAddress(adminId)).resolves.toBeNull();

    await db.update(userTable).set({ role: ROLES_ENUM.ADMIN, bannedAt: NOW }).where(eq(userTable.id, adminId));
    await expect(loadAlertEmailAddress(adminId)).resolves.toBeNull();
  });
});

describe("runAdminAlertPushSweep", () => {
  // Far from the other tests, so only the rows seeded here are inside the window.
  const SWEEP_NOW = new Date("2031-01-01T00:00:00.000Z");

  async function seedSweepAlert({
    ageMs,
    lastSeenAgeMs = ageMs,
    read = false,
    pushed = false,
  }: {
    ageMs: number;
    lastSeenAgeMs?: number;
    read?: boolean;
    pushed?: boolean;
  }) {
    const alert = await recordAndFind({ subjectId: uid("subj"), now: new Date(SWEEP_NOW.getTime() - ageMs) });
    await db.update(adminAlertTable).set({
      lastSeenAt: new Date(SWEEP_NOW.getTime() - lastSeenAgeMs),
      readAt: read ? SWEEP_NOW : null,
      pushedAt: pushed ? SWEEP_NOW : null,
    }).where(eq(adminAlertTable.id, alert.id));

    return alert.id;
  }

  test("enqueues the unread, unclaimed alerts first seen 2 minutes ago and seen in 24 hours, in one call", async () => {
    const due = await seedSweepAlert({ ageMs: 10 * MINUTE_IN_MS });
    const dueOld = await seedSweepAlert({ ageMs: DAY_IN_MS - MINUTE_IN_MS });
    // Frequent repeats keep `lastSeenAt` young. A lost job must still come back.
    const dueRepeating = await seedSweepAlert({ ageMs: 10 * MINUTE_IN_MS, lastSeenAgeMs: 0 });
    await seedSweepAlert({ ageMs: MINUTE_IN_MS / 2 });
    await seedSweepAlert({ ageMs: DAY_IN_MS + MINUTE_IN_MS });
    await seedSweepAlert({ ageMs: 10 * MINUTE_IN_MS, read: true });
    await seedSweepAlert({ ageMs: 10 * MINUTE_IN_MS, pushed: true });
    enqueueAdminAlertPushesMock.mockClear();

    await runAdminAlertPushSweep({ now: SWEEP_NOW });

    expect(enqueueAdminAlertPushesMock).toHaveBeenCalledOnce();
    expect(enqueueAdminAlertPushesMock.mock.calls[0]?.[0].alertIds.toSorted())
      .toEqual([due, dueOld, dueRepeating].toSorted());

    // The job claims the row, so the next sweep does not send the same rows again.
    const deliveryVersion = SWEEP_NOW.getTime() / 1000;
    for (const alertId of [due, dueOld, dueRepeating]) {
      await runJob({ alertId, deliveryVersion });
    }
    enqueueAdminAlertPushesMock.mockClear();
    await runAdminAlertPushSweep({ now: SWEEP_NOW });
    expect(enqueueAdminAlertPushesMock).not.toHaveBeenCalled();
  });
});
