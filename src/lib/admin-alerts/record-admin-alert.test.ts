import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  ADMIN_ALERT_KINDS,
  ADMIN_ALERT_SEVERITIES,
  type AdminAlertKind,
} from "@/lib/admin-alerts/alert-kinds";
import { ADMIN_ALERT_LOG_EVENT } from "@/lib/admin-alerts/alert-rules";
import {
  recordAdminAlert,
  recordAdminAlertInBackground,
  recordAdminAlertOrThrow,
  STORE_FAILED_MESSAGE,
} from "@/lib/admin-alerts/record-admin-alert";

const { getDBMock } = vi.hoisted(() => ({ getDBMock: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/db", () => ({ getDB: getDBMock }));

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
});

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
    const onConflictDoUpdate = vi.fn(async () => undefined);
    getDBMock.mockReturnValue({ insert: () => ({ values: () => ({ onConflictDoUpdate }) }) });

    await expect(recordAdminAlert({ kind, subjectId: null })).resolves.toBe(true);
    expect(onConflictDoUpdate).toHaveBeenCalledOnce();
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

  test("recordAdminAlertOrThrow resolves when D1 stores the row", async () => {
    getDBMock.mockReturnValue({ insert: () => ({ values: () => ({ onConflictDoUpdate: async () => undefined }) }) });

    await expect(recordAdminAlertOrThrow({ kind, subjectId: null })).resolves.toBeUndefined();
  });

  // Without a request context, the background write still runs and settles on its own.
  test("recordAdminAlertInBackground returns at once and still writes the row", async () => {
    const onConflictDoUpdate = vi.fn(async () => undefined);
    getDBMock.mockReturnValue({ insert: () => ({ values: () => ({ onConflictDoUpdate }) }) });

    expect(recordAdminAlertInBackground({ kind, subjectId: null })).toBeUndefined();
    await vi.waitFor(() => expect(onConflictDoUpdate).toHaveBeenCalledOnce());
  });
});
