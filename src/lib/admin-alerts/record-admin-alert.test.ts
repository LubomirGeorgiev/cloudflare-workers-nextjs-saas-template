import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { sql, type SQL } from "drizzle-orm";
import { SQLiteDialect } from "drizzle-orm/sqlite-core";

import {
  ADMIN_ALERT_KINDS,
  ADMIN_ALERT_SEVERITIES,
  type AdminAlertKind,
  type SenderSeverityAdminAlertKind,
} from "@/lib/admin-alerts/alert-kinds";
import { ADMIN_ALERT_LOG_EVENT } from "@/lib/admin-alerts/alert-rules";
import {
  RECORD_ADMIN_ALERT_RESULTS,
  recordAdminAlert,
  recordAdminAlertInBackground,
  recordAdminAlertOrThrow,
  STORE_FAILED_MESSAGE,
  type RecordAdminAlertParams,
} from "@/lib/admin-alerts/record-admin-alert";

const { enqueueAdminAlertPushesMock, getDBMock } = vi.hoisted(() => ({
  enqueueAdminAlertPushesMock: vi.fn(async (__params: { alertIds: readonly string[] }) => undefined),
  getDBMock: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/db", () => ({ getDB: getDBMock }));
vi.mock("@/lib/scheduler/enqueue", () => ({ enqueueAdminAlertPushes: enqueueAdminAlertPushesMock }));

const KINDS = Object.keys(ADMIN_ALERT_KINDS) as AdminAlertKind[];
const ERROR_KIND = KINDS.find((kind) => ADMIN_ALERT_KINDS[kind].severity === ADMIN_ALERT_SEVERITIES.ERROR);
const WARNING_KIND = KINDS.find((kind) => ADMIN_ALERT_KINDS[kind].severity === ADMIN_ALERT_SEVERITIES.WARNING);

let errorSpy: ReturnType<typeof vi.spyOn>;
let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  getDBMock.mockReset();
  enqueueAdminAlertPushesMock.mockClear();
});

// One D1 batch: the read of the row before the write, then the upsert. `before` is that row, or
// absent for a new row.
// `refused` = the upsert returns no row, as when an insert guard is false.
function storesRow({
  id = "aal_1",
  before,
  refused = false,
}: { id?: string; before?: { readAt: Date | null }; refused?: boolean } = {}) {
  const returning = vi.fn(() => ({ statement: "upsert" }));
  const onConflictDoUpdate = vi.fn(() => ({ returning }));
  const values = vi.fn(() => ({ onConflictDoUpdate }));
  const insertSelect = vi.fn((__query: SQL) => ({ onConflictDoUpdate }));
  const selectWhere = vi.fn((__where: unknown) => ({ statement: "select" }));
  const batch = vi.fn(async (__statements: unknown[]) => [before ? [before] : [], refused ? [] : [{ id }]]);

  getDBMock.mockReturnValue({
    insert: () => ({ values, select: insertSelect }),
    select: () => ({ from: () => ({ where: selectWhere }) }),
    batch,
  });

  return { values, insertSelect, onConflictDoUpdate, returning, selectWhere, batch };
}

function loggedEvents(spy: ReturnType<typeof vi.spyOn>): Record<string, unknown>[] {
  return spy.mock.calls.map(([line]: unknown[]) => JSON.parse(String(line)) as Record<string, unknown>);
}

describe("recordAdminAlert", () => {
  test.runIf(ERROR_KIND)("logs an error kind with console.error before it touches D1", async () => {
    const kind = ERROR_KIND as AdminAlertKind;
    getDBMock.mockImplementation(() => {
      expect(loggedEvents(errorSpy)[0]).toMatchObject({ event: ADMIN_ALERT_LOG_EVENT, kind });
      throw new Error("D1 unavailable");
    });

    await expect(recordAdminAlert({ kind, subjectId: null, details: { attempts: 1 } })).resolves.toBe(false);

    const events = loggedEvents(errorSpy);
    expect(events[0]).toEqual({
      event: ADMIN_ALERT_LOG_EVENT,
      kind,
      severity: ADMIN_ALERT_SEVERITIES.ERROR,
      subjectType: ADMIN_ALERT_KINDS[kind].subjectType,
      subjectId: null,
      teamId: null,
      details: { attempts: 1 },
    });
    expect(events[1]).toEqual({
      event: "admin_alert_store_failed",
      provider: "d1",
      operation: "upsert",
      outcome: "upstream_error",
      kind,
      errorName: "Error",
    });
    expect(JSON.stringify(events)).not.toContain("D1 unavailable");
    expect(getDBMock).toHaveBeenCalledTimes(1);
  });

  test.runIf(WARNING_KIND)("logs a warning kind with console.warn", async () => {
    const kind = WARNING_KIND as AdminAlertKind;
    getDBMock.mockImplementation(() => {
      throw new Error("D1 unavailable");
    });

    await recordAdminAlert({ kind, subjectId: "sub_1", teamId: "team_1" });

    expect(loggedEvents(warnSpy)).toEqual([expect.objectContaining({
      event: ADMIN_ALERT_LOG_EVENT,
      kind,
      severity: ADMIN_ALERT_SEVERITIES.WARNING,
      subjectId: "sub_1",
      teamId: "team_1",
      details: null,
    })]);
    expect(loggedEvents(errorSpy).map((event) => event.event)).toEqual(["admin_alert_store_failed"]);
  });

  test("resolves true when D1 stores the row", async () => {
    const [kind] = KINDS;
    const { onConflictDoUpdate } = storesRow();

    await expect(recordAdminAlert({ kind, subjectId: null })).resolves.toBe(true);
    expect(onConflictDoUpdate).toHaveBeenCalledOnce();
  });
});

describe("the Web Push job", () => {
  const [kind] = KINDS;

  test.each([
    ["a new row", undefined],
    ["a reopen of a read row", { readAt: new Date(0) }],
  ])("%s enqueues one push job for the stored id", async (_label, before) => {
    storesRow({ id: "aal_new", before });

    await expect(recordAdminAlert({ kind, subjectId: null })).resolves.toBe(true);
    expect(enqueueAdminAlertPushesMock).toHaveBeenCalledExactlyOnceWith({ alertIds: ["aal_new"] });
  });

  // Before the fix, a repeat before the first delivery enqueued one more job for each repeat.
  test("an unread repeat enqueues nothing, also before the first delivery", async () => {
    storesRow({ id: "aal_old", before: { readAt: null } });

    await expect(recordAdminAlert({ kind, subjectId: null })).resolves.toBe(true);
    expect(enqueueAdminAlertPushesMock).not.toHaveBeenCalled();
  });

  test("reads the row before the upsert, in the same batch", async () => {
    const { batch, selectWhere, returning } = storesRow();

    await recordAdminAlert({ kind, subjectId: null });

    expect(batch).toHaveBeenCalledExactlyOnceWith([selectWhere.mock.results[0]?.value, returning.mock.results[0]?.value]);
  });

  test("a failed enqueue still resolves true and logs a fixed line", async () => {
    storesRow();
    enqueueAdminAlertPushesMock.mockRejectedValueOnce(new Error("queue down: secret detail"));

    await expect(recordAdminAlert({ kind, subjectId: null })).resolves.toBe(true);
    await expect(recordAdminAlertOrThrow({ kind, subjectId: null })).resolves.toBe(RECORD_ADMIN_ALERT_RESULTS.STORED);

    const failures = loggedEvents(errorSpy).filter((event) => event.event === "admin_alert_push_enqueue_failed");
    expect(failures[0]).toEqual({
      event: "admin_alert_push_enqueue_failed",
      provider: "queue",
      operation: "send",
      kind,
      errorName: "Error",
    });
    expect(JSON.stringify(failures)).not.toContain("secret detail");
  });

  test("a failed store enqueues nothing", async () => {
    getDBMock.mockImplementation(() => {
      throw new Error("D1 unavailable");
    });

    await expect(recordAdminAlert({ kind, subjectId: null })).resolves.toBe(false);
    expect(enqueueAdminAlertPushesMock).not.toHaveBeenCalled();
  });

  test("the conflict update clears pushedAt only for a read row", async () => {
    const { onConflictDoUpdate } = storesRow();

    await recordAdminAlert({ kind, subjectId: null });

    const { set } = (onConflictDoUpdate.mock.calls[0] as unknown as [{ set: Record<string, unknown> }])[0];
    expect(set).toHaveProperty("pushedAt");
    expect(set.readAt).toBeNull();
  });
});

describe("the sender severity", () => {
  const senderKind = KINDS.find((kind) => "severityFromSender" in ADMIN_ALERT_KINDS[kind]);

  test.runIf(senderKind)("a kind marked severityFromSender stores and logs the sender severity", async () => {
    const { values } = storesRow();
    const severity = ADMIN_ALERT_KINDS[senderKind as AdminAlertKind].severity === ADMIN_ALERT_SEVERITIES.ERROR
      ? ADMIN_ALERT_SEVERITIES.WARNING
      : ADMIN_ALERT_SEVERITIES.ERROR;

    await recordAdminAlert({ kind: senderKind as SenderSeverityAdminAlertKind, severity, subjectId: null });

    expect(values).toHaveBeenCalledWith(expect.objectContaining({ severity }));
  });

  test("other kinds take no severity", () => {
    const kind = KINDS.find((candidate) => !("severityFromSender" in ADMIN_ALERT_KINDS[candidate])) as
      Exclude<AdminAlertKind, SenderSeverityAdminAlertKind>;
    // @ts-expect-error -- only a `severityFromSender` kind accepts a severity.
    const params: RecordAdminAlertParams = { kind, subjectId: null, severity: ADMIN_ALERT_SEVERITIES.ERROR };

    expect(params.kind).toBe(kind);
  });
});

describe("the record modes", () => {
  const [kind] = KINDS;
  const storeFails = () => getDBMock.mockImplementation(() => {
    throw new Error("D1 unavailable");
  });

  test("recordAdminAlertOrThrow throws the fixed message when D1 did not store the row", async () => {
    storeFails();

    await expect(recordAdminAlertOrThrow({ kind, subjectId: null })).rejects.toThrow(STORE_FAILED_MESSAGE);
  });

  test("recordAdminAlertOrThrow resolves stored when D1 stores the row", async () => {
    storesRow();

    await expect(recordAdminAlertOrThrow({ kind, subjectId: null })).resolves.toBe(RECORD_ADMIN_ALERT_RESULTS.STORED);
  });

  // Without a request context, the background write still runs and settles on its own.
  test("recordAdminAlertInBackground returns at once and still writes the row", async () => {
    const { onConflictDoUpdate } = storesRow();

    expect(recordAdminAlertInBackground({ kind, subjectId: null })).toBeUndefined();
    await vi.waitFor(() => expect(onConflictDoUpdate).toHaveBeenCalledOnce());
  });
});

describe("the insert guard", () => {
  const [kind] = KINDS;
  const dialect = new SQLiteDialect();
  const guard = vi.fn((dedupeKey: string) => sql`guard_for(${dedupeKey})`);

  afterEach(() => {
    guard.mockClear();
  });

  test("inserts from a select that holds the guard and every column of the table", async () => {
    const { values, insertSelect } = storesRow();

    await expect(recordAdminAlertOrThrow({ kind, subjectId: null, insertGuard: guard }))
      .resolves.toBe(RECORD_ADMIN_ALERT_RESULTS.STORED);

    expect(values).not.toHaveBeenCalled();
    const [dedupeKey] = guard.mock.calls[0] ?? [];
    const { sql: query, params } = dialect.sqlToQuery(insertSelect.mock.calls[0]?.[0] ?? sql``);
    expect(query).toMatch(/^select .+ where guard_for\(\?\)$/);
    expect(params.at(-1)).toBe(dedupeKey);
    // The schema defaults run: an id with the table prefix, and no null in a not-null column.
    expect(params.some((param) => typeof param === "string" && param.startsWith("aal_"))).toBe(true);
  });

  test("a false guard resolves refused, with no store failure in the log", async () => {
    storesRow({ refused: true });

    await expect(recordAdminAlertOrThrow({ kind, subjectId: null, insertGuard: guard }))
      .resolves.toBe(RECORD_ADMIN_ALERT_RESULTS.REFUSED);

    expect(loggedEvents(errorSpy).map((event) => event.event)).not.toContain("admin_alert_store_failed");
    expect(enqueueAdminAlertPushesMock).not.toHaveBeenCalled();
  });

  test("a failed store with a guard still throws", async () => {
    getDBMock.mockImplementation(() => {
      throw new Error("D1 unavailable");
    });

    await expect(recordAdminAlertOrThrow({ kind, subjectId: null, insertGuard: guard })).rejects.toThrow(STORE_FAILED_MESSAGE);
  });
});
