import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { SQLiteDialect } from "drizzle-orm/sqlite-core";

import { ROLES_ENUM } from "@/app/enums";
import {
  ADMIN_ALERT_KINDS,
  ADMIN_ALERT_SEVERITIES,
  type AdminAlertKind,
  type AdminAlertSeverity,
} from "@/lib/admin-alerts/alert-kinds";
import {
  PUSH_CHANNELS,
  PUSH_SEVERITY_LEVELS,
  buildAlertEmailDedupeKey,
  buildAlertPushPayload,
  type PushDeviceSettings,
  type WebPushResult,
} from "@/lib/push/push-rules";

const {
  enqueueAdminAlertPushesMock,
  hasAlertEmailOptInMock,
  isWebPushConfiguredMock,
  listAlertEmailRecipientIdsMock,
  sendAdminAlertEmailsMock,
  sendWebPushMock,
  db,
} = vi.hoisted(() => ({
  enqueueAdminAlertPushesMock: vi.fn(async (__params: { alertIds: readonly string[] }) => undefined),
  hasAlertEmailOptInMock: vi.fn(async () => false),
  isWebPushConfiguredMock: vi.fn(() => true),
  listAlertEmailRecipientIdsMock: vi.fn(async (): Promise<string[]> => []),
  sendAdminAlertEmailsMock: vi.fn(async (__params: {
    alertId: string;
    recipients: readonly { userId: string; dedupeKey: string }[];
    title: string;
    summary: string;
  }) => undefined),
  sendWebPushMock: vi.fn(),
  db: {
    alert: vi.fn(),
    devices: vi.fn(),
    claim: vi.fn(),
    selectLimit: vi.fn(),
    selectWhere: vi.fn(),
    updates: [] as { values: Record<string, unknown>; where: unknown }[],
    batches: [] as unknown[][],
  },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/push/web-push", () => ({ isWebPushConfigured: isWebPushConfiguredMock, sendWebPush: sendWebPushMock }));
vi.mock("@/lib/push/alert-email-recipients", () => ({
  hasAlertEmailOptIn: hasAlertEmailOptInMock,
  listAlertEmailRecipientIds: listAlertEmailRecipientIdsMock,
}));
vi.mock("@/utils/email", () => ({ sendAdminAlertEmails: sendAdminAlertEmailsMock }));
vi.mock("@/lib/scheduler/enqueue", () => ({ enqueueAdminAlertPushes: enqueueAdminAlertPushesMock, QUEUE_MESSAGES_PER_SEND: 100 }));
vi.mock("@/db", () => ({ getDB: () => fakeDB }));

// The chains end in a thenable, so `await` and `db.batch` both take them. The claim update ends in
// `.returning()`, which resolves the rows that it changed.
const fakeDB = {
  query: {
    adminAlertTable: { findFirst: (...args: unknown[]) => db.alert(...args) },
    pushSubscriptionTable: { findMany: (...args: unknown[]) => db.devices(...args) },
  },
  update: () => ({
    set: (values: Record<string, unknown>) => ({
      where: (where: unknown) => {
        const statement = { kind: "update", values, where };
        db.updates.push(statement);

        return {
          ...statement,
          returning: async () => db.claim(statement),
          then: (resolve: (value: unknown) => void) => resolve(undefined),
        };
      },
    }),
  }),
  delete: () => ({ where: (where: unknown) => ({ kind: "delete", where }) }),
  batch: async (statements: unknown[]) => {
    db.batches.push(statements);

    return [];
  },
  select: () => ({
    from: () => ({
      where: (where: unknown) => {
        db.selectWhere(where);

        return { orderBy: () => ({ limit: (limit: number) => db.selectLimit(limit) }) };
      },
    }),
  }),
};

const { processAdminAlertPushJob, runAdminAlertPushSweep } = await import("@/lib/push/alert-push-job");

const dialect = new SQLiteDialect();
const KINDS = Object.keys(ADMIN_ALERT_KINDS) as AdminAlertKind[];
const [ANY_KIND = "stripe_webhook_failed"] = KINDS;
const NOW = new Date("2026-12-12T10:00:00.000Z");
const DELIVERY_VERSION = NOW.getTime() / 1000;
const FIRST_ATTEMPT = { alertId: "aal_1", deliveryVersion: DELIVERY_VERSION, attempts: 1 };
const ALL_ON: PushDeviceSettings = {
  severityLevel: PUSH_SEVERITY_LEVELS.ALL,
  internalEnabled: true,
  externalEnabled: true,
  disabledKinds: [],
};
const LIVE_ADMIN = { role: ROLES_ENUM.ADMIN, bannedAt: null };

function alertRow(overrides: { severity?: AdminAlertSeverity; readAt?: Date | null; pushedAt?: Date | null } = {}) {
  return {
    id: "aal_1",
    kind: ANY_KIND,
    severity: ADMIN_ALERT_SEVERITIES.ERROR,
    details: { code: "backup.failed", teamId: "team_secret" },
    readAt: null,
    pushedAt: null,
    ...overrides,
  };
}

function device({
  id,
  user = LIVE_ADMIN,
  ...settings
}: Partial<PushDeviceSettings> & { id: string; user?: { role: string; bannedAt: Date | null } }) {
  return {
    id,
    endpoint: `https://fcm.googleapis.com/fcm/send/${id}`,
    p256dh: "p256dh",
    auth: "auth",
    adminSettings: { ...ALL_ON, ...settings },
    user,
  };
}

function sentEndpoints(): string[] {
  return sendWebPushMock.mock.calls.map(([params]) => (params as { subscription: { endpoint: string } }).subscription.endpoint);
}

function emailedUserIds(): string[] {
  return sendAdminAlertEmailsMock.mock.calls.flatMap(([params]) => params.recipients.map(({ userId }) => userId));
}

function claims() {
  return db.updates.filter(({ values }) => "pushedAt" in values);
}

function render(where: unknown): { sql: string; params: unknown[] } {
  return dialect.sqlToQuery(where as SQL);
}

const OK: WebPushResult = { ok: true };
const GONE: WebPushResult = { ok: false, gone: true, status: 410, transient: false };
const TRANSIENT: WebPushResult = { ok: false, gone: false, status: 503, transient: true };
const PERMANENT: WebPushResult = { ok: false, gone: false, status: 400, transient: false };

let warnSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  isWebPushConfiguredMock.mockReturnValue(true);
  db.alert.mockResolvedValue(alertRow());
  db.devices.mockResolvedValue([]);
  db.claim.mockResolvedValue([{ id: "aal_1" }]);
  db.selectLimit.mockResolvedValue([]);
  listAlertEmailRecipientIdsMock.mockResolvedValue([]);
  hasAlertEmailOptInMock.mockResolvedValue(false);
  sendWebPushMock.mockResolvedValue(OK);
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  db.updates.length = 0;
  db.batches.length = 0;
});

describe("processAdminAlertPushJob", () => {
  test.each([
    ["is gone", undefined],
    ["is read", alertRow({ readAt: NOW })],
  ])("does nothing when the alert %s", async (_label, row) => {
    db.alert.mockResolvedValue(row);
    db.devices.mockResolvedValue([device({ id: "psub_1" })]);
    listAlertEmailRecipientIdsMock.mockResolvedValue(["usr_1"]);

    await processAdminAlertPushJob(FIRST_ATTEMPT);

    expect(sendWebPushMock).not.toHaveBeenCalled();
    expect(sendAdminAlertEmailsMock).not.toHaveBeenCalled();
    expect(db.updates).toEqual([]);
  });

  test("claims the occurrence with one conditional update before any send", async () => {
    db.devices.mockResolvedValue([device({ id: "psub_1" })]);
    sendWebPushMock.mockImplementation(async () => {
      expect(claims()).toHaveLength(1);
      return OK;
    });

    await processAdminAlertPushJob(FIRST_ATTEMPT);

    const [claim] = claims();
    expect(claim?.values.pushedAt).toEqual(NOW);
    const { sql } = render(claim?.where);
    expect(sql).toMatch(/"readAt" is null/);
    expect(sql).toMatch(/"pushedAt" is null/);
    expect(sentEndpoints()).toHaveLength(1);
  });

  // Two jobs for one occurrence: only the one whose conditional update changed the row delivers.
  test("a job that loses the claim sends nothing", async () => {
    db.claim.mockResolvedValue([]);
    db.devices.mockResolvedValue([device({ id: "psub_1" })]);
    listAlertEmailRecipientIdsMock.mockResolvedValue(["usr_1"]);

    await processAdminAlertPushJob(FIRST_ATTEMPT);

    expect(sendWebPushMock).not.toHaveBeenCalled();
    expect(sendAdminAlertEmailsMock).not.toHaveBeenCalled();
  });

  test("a retry continues its own claim with no second update", async () => {
    db.alert.mockResolvedValue(alertRow({ pushedAt: NOW }));
    db.devices.mockResolvedValue([device({ id: "psub_1" })]);

    await processAdminAlertPushJob({ ...FIRST_ATTEMPT, attempts: 2 });

    expect(claims()).toEqual([]);
    expect(sentEndpoints()).toHaveLength(1);
  });

  // Null on a retry: a reopen after this claim, or a first attempt that stopped before its claim.
  // The reopen job or the sweep delivers it, with its own version and email dedupe key.
  test.each([
    ["another job claimed the occurrence", new Date(NOW.getTime() + 60_000)],
    ["a reopen cleared the claim", null],
  ])("a retry sends nothing when %s", async (_label, pushedAt) => {
    db.alert.mockResolvedValue(alertRow({ pushedAt }));
    db.devices.mockResolvedValue([device({ id: "psub_1" })]);
    listAlertEmailRecipientIdsMock.mockResolvedValue(["usr_1"]);

    await processAdminAlertPushJob({ ...FIRST_ATTEMPT, attempts: 2 });

    expect(sendWebPushMock).not.toHaveBeenCalled();
    expect(sendAdminAlertEmailsMock).not.toHaveBeenCalled();
    expect(claims()).toEqual([]);
  });

  test("sends only to devices of live admins whose settings take the alert", async () => {
    db.devices.mockResolvedValue([
      device({ id: "psub_live" }),
      device({ id: "psub_demoted", user: { role: ROLES_ENUM.USER, bannedAt: null } }),
      device({ id: "psub_banned", user: { role: ROLES_ENUM.ADMIN, bannedAt: NOW } }),
      device({ id: "psub_off", severityLevel: PUSH_SEVERITY_LEVELS.OFF }),
      device({ id: "psub_kind_off", disabledKinds: [ANY_KIND] }),
      { ...device({ id: "psub_no_settings" }), adminSettings: null },
    ]);

    await processAdminAlertPushJob(FIRST_ATTEMPT);

    expect(db.devices).toHaveBeenCalledWith(expect.objectContaining({ where: { channel: PUSH_CHANNELS.ADMIN } }));
    expect(sentEndpoints()).toEqual([device({ id: "psub_live" }).endpoint]);
    expect(sendWebPushMock).toHaveBeenCalledWith({
      subscription: expect.objectContaining({ endpoint: device({ id: "psub_live" }).endpoint, p256dh: "p256dh", auth: "auth" }),
      payload: buildAlertPushPayload({ alert: alertRow() }),
      ttlSeconds: expect.any(Number),
    });
  });

  test("deletes gone devices and stores each result in one batch, by the id that each send carries", async () => {
    db.devices.mockResolvedValue([device({ id: "psub_ok" }), device({ id: "psub_gone" }), device({ id: "psub_failed" })]);
    // The sends settle out of order. The results must still reach the right devices.
    sendWebPushMock.mockImplementation(async ({ subscription }: { subscription: { endpoint: string } }) => {
      if (subscription.endpoint.endsWith("psub_gone")) {
        return GONE;
      }

      if (subscription.endpoint.endsWith("psub_failed")) {
        return PERMANENT;
      }

      await new Promise((resolve) => {
        setTimeout(resolve, 1);
      });
      return OK;
    });

    await processAdminAlertPushJob(FIRST_ATTEMPT);

    expect(db.batches).toHaveLength(1);
    const [statements = []] = db.batches as { kind: string; values?: Record<string, unknown>; where: unknown }[][];
    const deleted = statements.filter((statement) => statement.kind === "delete");
    const updated = statements.filter((statement) => statement.kind === "update");
    expect(deleted.map(({ where }) => render(where).params)).toEqual([["psub_gone"]]);
    expect(updated.map(({ values, where }) => ({ values: Object.keys(values ?? {}), ids: render(where).params })))
      .toEqual([
        { values: ["lastSuccessAt", "consecutiveFailures"], ids: ["psub_ok"] },
        { values: ["lastFailureAt", "consecutiveFailures"], ids: ["psub_failed"] },
      ]);
    expect(claims()).toHaveLength(1);
  });

  test("emails an error alert to each recipient, with one dedupe key for each occurrence and recipient", async () => {
    listAlertEmailRecipientIdsMock.mockResolvedValue(["usr_1", "usr_2"]);
    const payload = buildAlertPushPayload({ alert: alertRow() });

    await processAdminAlertPushJob(FIRST_ATTEMPT);

    expect(sendAdminAlertEmailsMock).toHaveBeenCalledExactlyOnceWith({
      alertId: "aal_1",
      recipients: ["usr_1", "usr_2"].map((userId) => ({
        userId,
        dedupeKey: buildAlertEmailDedupeKey({ alertId: "aal_1", deliveryVersion: DELIVERY_VERSION, userId }),
      })),
      title: payload.title,
      summary: payload.body,
    });
    expect(sendAdminAlertEmailsMock.mock.calls[0]?.[0].summary).not.toContain("team_secret");
  });

  test("does not read the email recipients for a warning", async () => {
    db.alert.mockResolvedValue(alertRow({ severity: ADMIN_ALERT_SEVERITIES.WARNING }));

    await processAdminAlertPushJob(FIRST_ATTEMPT);

    expect(listAlertEmailRecipientIdsMock).not.toHaveBeenCalled();
    expect(emailedUserIds()).toEqual([]);
  });

  test("with push off it reads no device, and still sends the email", async () => {
    isWebPushConfiguredMock.mockReturnValue(false);
    listAlertEmailRecipientIdsMock.mockResolvedValue(["usr_1"]);

    await processAdminAlertPushJob(FIRST_ATTEMPT);

    expect(db.devices).not.toHaveBeenCalled();
    expect(sendWebPushMock).not.toHaveBeenCalled();
    expect(emailedUserIds()).toEqual(["usr_1"]);
    expect(claims()).toHaveLength(1);
  });

  // The device retry depends on the devices only. The email goes out first, and its key stops a
  // second send on the retry.
  test("throws to retry when every device send failed for a transient reason, after the email", async () => {
    db.devices.mockResolvedValue([device({ id: "psub_1" }), device({ id: "psub_2" })]);
    listAlertEmailRecipientIdsMock.mockResolvedValue(["usr_1"]);
    sendWebPushMock.mockResolvedValue(TRANSIENT);

    await expect(processAdminAlertPushJob(FIRST_ATTEMPT)).rejects.toThrow();
    // The failure counts are stored before the retry.
    expect(db.batches).toHaveLength(1);

    db.alert.mockResolvedValue(alertRow({ pushedAt: NOW }));
    await expect(processAdminAlertPushJob({ ...FIRST_ATTEMPT, attempts: 2 })).rejects.toThrow();

    const keys = sendAdminAlertEmailsMock.mock.calls.flatMap(([params]) => params.recipients.map(({ dedupeKey }) => dedupeKey));
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
  });

  test.each([
    ["one device got it", [OK, TRANSIENT]],
    ["a failure cannot pass on a retry", [TRANSIENT, PERMANENT]],
    ["every device is gone", [GONE]],
  ])("does not retry when %s", async (_label, results) => {
    db.devices.mockResolvedValue(results.map((__, index) => device({ id: `psub_${index}` })));
    for (const result of results) {
      sendWebPushMock.mockResolvedValueOnce(result);
    }

    await expect(processAdminAlertPushJob(FIRST_ATTEMPT)).resolves.toBeUndefined();
  });

  test("a bad VAPID key fails the sends as a refusal without a retry, and the email still goes out", async () => {
    db.devices.mockResolvedValue([device({ id: "psub_1" })]);
    listAlertEmailRecipientIdsMock.mockResolvedValue(["usr_1"]);
    sendWebPushMock.mockRejectedValue(new DOMException("bad key", "DataError"));

    await expect(processAdminAlertPushJob(FIRST_ATTEMPT)).resolves.toBeUndefined();

    expect(emailedUserIds()).toEqual(["usr_1"]);
    const logged = warnSpy.mock.calls.map((args: unknown[]) => String(args[0])).join("\n");
    expect(logged).toContain('"refusals":["vapid_signing_failed"]');
  });

  test("a failed result store does not stop the email", async () => {
    db.devices.mockResolvedValue([device({ id: "psub_1" })]);
    listAlertEmailRecipientIdsMock.mockResolvedValue(["usr_1"]);
    const batch = vi.spyOn(fakeDB, "batch").mockRejectedValue(new Error("D1 unavailable"));

    await processAdminAlertPushJob(FIRST_ATTEMPT);

    expect(batch).toHaveBeenCalledOnce();
    expect(sendAdminAlertEmailsMock).toHaveBeenCalledOnce();
  });

  test("logs a failed send with its status, and never the endpoint", async () => {
    db.devices.mockResolvedValue([device({ id: "psub_secret_endpoint" })]);
    sendWebPushMock.mockResolvedValue(PERMANENT);

    await processAdminAlertPushJob(FIRST_ATTEMPT);

    const logged = [...warnSpy.mock.calls, ...errorSpy.mock.calls].map((args) => String(args[0])).join("\n");
    expect(logged).toContain('"statuses":[400]');
    expect(logged).not.toContain("psub_secret_endpoint");
    expect(logged).not.toContain("fcm.googleapis.com");
  });
});

describe("runAdminAlertPushSweep", () => {
  test("does nothing when push is off and no admin wants email", async () => {
    isWebPushConfiguredMock.mockReturnValue(false);

    await runAdminAlertPushSweep({ now: NOW });

    expect(db.selectWhere).not.toHaveBeenCalled();
    expect(enqueueAdminAlertPushesMock).not.toHaveBeenCalled();
  });

  test("runs when push is off but an admin wants email", async () => {
    isWebPushConfiguredMock.mockReturnValue(false);
    hasAlertEmailOptInMock.mockResolvedValue(true);
    db.selectLimit.mockResolvedValue([{ id: "aal_1" }]);

    await runAdminAlertPushSweep({ now: NOW });

    expect(enqueueAdminAlertPushesMock).toHaveBeenCalledExactlyOnceWith({ alertIds: ["aal_1"] });
  });

  test("enqueues the due unread, unclaimed alerts in one call of at most one queue batch", async () => {
    db.selectLimit.mockResolvedValue([{ id: "aal_1" }, { id: "aal_2" }]);

    await runAdminAlertPushSweep({ now: NOW });

    expect(enqueueAdminAlertPushesMock).toHaveBeenCalledExactlyOnceWith({ alertIds: ["aal_1", "aal_2"] });
    expect(db.selectLimit).toHaveBeenCalledWith(100);

    const { sql, params } = render(db.selectWhere.mock.calls[0]?.[0]);
    expect(sql).toMatch(/"readAt" is null/);
    expect(sql).toMatch(/"pushedAt" is null/);
    // Seen in the last 24 hours, and first seen at least 2 minutes ago, so repeats cannot hide a
    // lost job. The timestamp columns store seconds.
    expect(sql).toMatch(/"lastSeenAt" >= \?/);
    expect(sql).toMatch(/"firstSeenAt" <= \?/);
    const nowSeconds = NOW.getTime() / 1000;
    expect(params).toEqual([nowSeconds - 24 * 60 * 60, nowSeconds - 2 * 60]);
  });

  test("enqueues nothing when no alert is due", async () => {
    await runAdminAlertPushSweep({ now: NOW });

    expect(enqueueAdminAlertPushesMock).not.toHaveBeenCalled();
  });
});
