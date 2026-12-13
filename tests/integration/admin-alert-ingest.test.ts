/// <reference types="@cloudflare/vitest-plugin/types" />

// The ingest scope through real requests against D1: the alert ingest, the heartbeat ping, the
// missed sweep, and the walls around a machine key. Paths come from the internal document.

import { env } from "cloudflare:workers";
import { createExecutionContext } from "cloudflare:test";
import { and, count, eq } from "drizzle-orm";
import { expect, test, vi } from "vitest";

// The admin MCP and document routes are reached through the Worker entrypoint, which imports the page handler.
vi.mock("vinext/server/fetch-handler", () => ({ default: { fetch: vi.fn() } }));

import { buildHeartbeatPingUrl } from "@/app/[locale]/(app)/(admin)/admin/heartbeats/_components/heartbeat-display";
import { ADMIN_API_OPENAPI_PATH, ADMIN_MCP_PATH } from "@/constants";
import { getDB } from "@/db";
import { adminAlertTable, apiKeyTable, heartbeatCheckTable, type AdminAlert } from "@/db/schema";
import { ADMIN_ALERT_KINDS, ADMIN_ALERT_SEVERITIES, type AdminAlertKind } from "@/lib/admin-alerts/alert-kinds";
import { buildAlertDedupeKey } from "@/lib/admin-alerts/alert-rules";
import { EXTERNAL_ALERT_UNREAD_CAP_PER_KEY } from "@/lib/admin-alerts/external-alert-rules";
import { INGEST_EXTERNAL_ALERT_RESULTS, ingestExternalAlert } from "@/lib/admin-alerts/ingest-external-alert";
import { ADMIN_ALERTS_INGEST_SCOPE, ADMIN_OPERATOR_SCOPE_NAMES } from "@/lib/api/admin-scopes";
import { listAdminAlerts } from "@/lib/admin-alerts/admin-alerts";
import { ADMIN_ALERT_LIST_STATES } from "@/lib/admin-alerts/alert-rules";
import { HEARTBEAT_PING_STATUSES } from "@/lib/heartbeats/heartbeat-rules";
import { runHeartbeatSweep } from "@/lib/heartbeats/heartbeats";
import { mapInBatches } from "@/utils/map-in-batches";
import { adminApiTools, pathFor, seedAdminKey, seedKey, send, uid } from "./helpers/admin-api";

const { default: worker } = await import("../../worker-entrypoint");

const db = getDB();
const ORIGIN = "https://example.com";
const INTERVAL_SECONDS = 60;
const GRACE_SECONDS = 60;
// Past the interval and the grace time of every check in this file.
const OVERDUE_MS = (INTERVAL_SECONDS + GRACE_SECONDS + 60) * 1000;

const ingestPath = pathFor({ operationId: "adminIngestAlert" });
const listAlertsPath = pathFor({ operationId: "adminListAlerts" });
const INGEST_OPERATION_IDS = ["adminIngestAlert", "adminPingHeartbeat"];

// The store logs one line per alert by design; the tests do not need it on the console.
vi.spyOn(console, "error").mockImplementation(() => undefined);
vi.spyOn(console, "warn").mockImplementation(() => undefined);

interface ProblemBody {
  code?: string;
  detail?: string;
  title?: string;
  status?: number;
  type?: string;
  recorded?: boolean;
  received?: boolean;
}

/** One admin with an operator key and an ingest-only key. */
async function seedKeys(): Promise<{ operator: string; ingest: { id: string; secret: string } }> {
  const { secret: operator, userId } = await seedAdminKey([...ADMIN_OPERATOR_SCOPE_NAMES]);
  const ingest = await seedKey({ userId, scopes: [ADMIN_ALERTS_INGEST_SCOPE] });

  return { operator, ingest };
}

async function seedCheck({
  apiKeyId,
  createdAt = new Date(),
  lastPingAt = null,
  pausedAt = null,
}: {
  apiKeyId: string;
  createdAt?: Date;
  lastPingAt?: Date | null;
  pausedAt?: Date | null;
}): Promise<{ id: string; name: string }> {
  const name = uid("check");
  const [check] = await db
    .insert(heartbeatCheckTable)
    .values({ name, intervalSeconds: INTERVAL_SECONDS, graceSeconds: GRACE_SECONDS, apiKeyId, createdAt, lastPingAt, pausedAt })
    .returning({ id: heartbeatCheckTable.id });

  if (!check) {
    throw new Error("seed check was not stored");
  }

  return { id: check.id, name };
}

async function readCheck(id: string) {
  const [check] = await db.select().from(heartbeatCheckTable).where(eq(heartbeatCheckTable.id, id));

  return check;
}

async function alertsOf({ kind, subjectId }: { kind: AdminAlertKind; subjectId: string }): Promise<AdminAlert[]> {
  return db
    .select()
    .from(adminAlertTable)
    .where(and(eq(adminAlertTable.kind, kind), eq(adminAlertTable.subjectId, subjectId)));
}

function ping({ name, secret, body }: { name: string; secret: string; body?: unknown }) {
  return send<ProblemBody>({
    method: "POST",
    path: pathFor({ operationId: "adminPingHeartbeat", params: { name } }),
    secret,
    body,
  });
}

async function workerRequest({ path, secret, init }: { path: string; secret: string; init?: RequestInit }) {
  return worker.fetch(
    new Request(`${ORIGIN}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${secret}`, ...(init?.headers ?? {}) },
    }),
    env,
    createExecutionContext(),
  );
}

test("the ping URL on the heartbeats page is the mounted ping route", () => {
  const name = "nightly-backup";

  expect(new URL(buildHeartbeatPingUrl({ origin: ORIGIN, name })).pathname)
    .toBe(pathFor({ operationId: "adminPingHeartbeat", params: { name } }));
});

test("an ingest key records an external alert with the sender severity and code", async () => {
  const { ingest } = await seedKeys();
  const code = "backup.failed";

  const response = await send<ProblemBody>({
    method: "POST",
    path: ingestPath,
    secret: ingest.secret,
    body: { severity: ADMIN_ALERT_SEVERITIES.ERROR, code, details: { size: 3 } },
  });

  expect(response).toEqual({ status: 200, body: { recorded: true } });

  const [row] = await alertsOf({ kind: "external_alert", subjectId: ingest.id });

  expect(row).toMatchObject({
    severity: ADMIN_ALERT_SEVERITIES.ERROR,
    subjectType: ADMIN_ALERT_KINDS.external_alert.subjectType,
    details: { code, size: 3 },
    count: 1,
  });
});

test("the ingest body is strict", async () => {
  const { ingest } = await seedKeys();

  const response = await send<ProblemBody>({
    method: "POST",
    path: ingestPath,
    secret: ingest.secret,
    body: { severity: ADMIN_ALERT_SEVERITIES.WARNING, code: "x", message: "free text" },
  });

  expect(response.status).toBe(400);
  expect(response.body.code).toBe("INPUT_PARSE_ERROR");
  expect(await alertsOf({ kind: "external_alert", subjectId: ingest.id })).toEqual([]);
});

test("an ingest key can read nothing: no alert list, no admin MCP, no internal document", async () => {
  const { ingest } = await seedKeys();

  const list = await send<ProblemBody>({ path: listAlertsPath, secret: ingest.secret });

  expect(list.status).toBe(403);
  expect(list.body.code).toBe("FORBIDDEN");

  const [mcp, document] = await Promise.all([
    workerRequest({
      path: ADMIN_MCP_PATH,
      secret: ingest.secret,
      init: {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      },
    }),
    workerRequest({ path: ADMIN_API_OPENAPI_PATH, secret: ingest.secret }),
  ]);

  expect(mcp.status).toBe(403);
  expect(document.status).toBe(403);
});

test("an operator key cannot ingest, and its admin MCP session shows no ingest tool", async () => {
  const { operator } = await seedKeys();

  const refused = await send<ProblemBody>({
    method: "POST",
    path: ingestPath,
    secret: operator,
    body: { severity: ADMIN_ALERT_SEVERITIES.WARNING, code: "x" },
  });

  expect(refused.status).toBe(403);
  expect(refused.body.code).toBe("FORBIDDEN");

  const response = await workerRequest({
    path: ADMIN_MCP_PATH,
    secret: operator,
    init: {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    },
  });
  const line = (await response.text()).split("\n").find((candidate) => candidate.startsWith("data: "));
  const message = JSON.parse(line?.slice("data: ".length) ?? "{}") as { result?: { tools?: { name: string }[] } };
  const toolNames = (message.result?.tools ?? []).map((tool) => tool.name);
  const ingestToolNames = adminApiTools
    .filter((tool) => INGEST_OPERATION_IDS.includes(tool.operationId))
    .map((tool) => tool.name);

  expect(response.status).toBe(200);
  expect(toolNames.length).toBeGreaterThan(0);
  expect(ingestToolNames).toHaveLength(INGEST_OPERATION_IDS.length);
  expect(toolNames.filter((name) => ingestToolNames.includes(name))).toEqual([]);
});

test("a key in the query string gets 400 and changes nothing", async () => {
  const { ingest } = await seedKeys();
  const check = await seedCheck({ apiKeyId: ingest.id });

  const alert = await send<ProblemBody>({
    method: "POST",
    path: `${ingestPath}?key=${encodeURIComponent(ingest.secret)}`,
    secret: ingest.secret,
    body: { severity: ADMIN_ALERT_SEVERITIES.ERROR, code: "leak" },
  });
  const heartbeat = await send<ProblemBody>({
    method: "POST",
    path: `${pathFor({ operationId: "adminPingHeartbeat", params: { name: check.name } })}?token=${encodeURIComponent(ingest.secret)}`,
    secret: ingest.secret,
  });

  for (const response of [alert, heartbeat]) {
    expect(response.status).toBe(400);
    expect(response.body.code).toBe("BAD_REQUEST");
  }

  expect(await alertsOf({ kind: "external_alert", subjectId: ingest.id })).toEqual([]);
  expect((await readCheck(check.id))?.lastPingAt).toBeNull();
});

test("a key in the query string with no bearer header gets 401 and changes nothing", async () => {
  const { ingest } = await seedKeys();
  const check = await seedCheck({ apiKeyId: ingest.id });
  const pingPath = pathFor({ operationId: "adminPingHeartbeat", params: { name: check.name } });

  const response = await worker.fetch(
    new Request(`${ORIGIN}${pingPath}?key=${encodeURIComponent(ingest.secret)}`, { method: "POST" }),
    env,
    createExecutionContext(),
  );

  expect(response.status).toBe(401);
  expect((await readCheck(check.id))?.lastPingAt).toBeNull();
});

test("at the unread cap the key gets 429, and a flood records one cap alert", async () => {
  const { ingest } = await seedKeys();
  const now = new Date();

  await mapInBatches({
    items: Array.from({ length: EXTERNAL_ALERT_UNREAD_CAP_PER_KEY }, (_, index) => `seed-${index}`),
    batchSize: 10,
    fn: (occurrenceId) => db.insert(adminAlertTable).values({
      kind: "external_alert",
      severity: ADMIN_ALERT_SEVERITIES.WARNING,
      dedupeKey: buildAlertDedupeKey({ kind: "external_alert", subjectId: ingest.id, occurrenceId }),
      subjectType: ADMIN_ALERT_KINDS.external_alert.subjectType,
      subjectId: ingest.id,
      count: 1,
      firstSeenAt: now,
      lastSeenAt: now,
    }),
  });

  const body = { severity: ADMIN_ALERT_SEVERITIES.ERROR, code: "one.more" };
  const first = await send<ProblemBody>({ method: "POST", path: ingestPath, secret: ingest.secret, body });
  const second = await send<ProblemBody>({ method: "POST", path: ingestPath, secret: ingest.secret, body });

  for (const response of [first, second]) {
    expect(response.status).toBe(429);
    expect(response.body.code).toBe("RATE_LIMITED");
  }

  // The cap alert is a background write.
  await vi.waitFor(async () => {
    const capAlerts = await alertsOf({ kind: "external_alert_cap_reached", subjectId: ingest.id });

    expect(capAlerts).toHaveLength(1);
    expect(capAlerts[0]?.count).toBe(2);
  });

  const [stored] = await db
    .select({ value: count() })
    .from(adminAlertTable)
    .where(and(eq(adminAlertTable.kind, "external_alert"), eq(adminAlertTable.subjectId, ingest.id)));

  expect(stored?.value).toBe(EXTERNAL_ALERT_UNREAD_CAP_PER_KEY);
});

test("an unknown name and a check of another key get the same 404", async () => {
  const [owner, other] = await Promise.all([seedKeys(), seedKeys()]);
  const check = await seedCheck({ apiKeyId: owner.ingest.id });

  const wrongKey = await ping({ name: check.name, secret: other.ingest.secret });
  const unknownName = await ping({ name: uid("missing"), secret: other.ingest.secret });

  expect(wrongKey.status).toBe(404);
  expect(wrongKey.body.code).toBe("NOT_FOUND");
  expect(unknownName).toEqual(wrongKey);
  expect((await readCheck(check.id))?.lastPingAt).toBeNull();
});

test("a failed run records heartbeat_failed, and the next ok ping records the recovery", async () => {
  const { ingest } = await seedKeys();
  const check = await seedCheck({ apiKeyId: ingest.id });
  const fail = { status: HEARTBEAT_PING_STATUSES.FAIL, exitCode: 2 };

  expect(await ping({ name: check.name, secret: ingest.secret, body: fail })).toEqual({ status: 200, body: { received: true } });
  const failedAt = (await readCheck(check.id))?.failedAt;
  expect(failedAt).toBeInstanceOf(Date);

  await ping({ name: check.name, secret: ingest.secret, body: fail });

  const failed = await alertsOf({ kind: "heartbeat_failed", subjectId: check.id });
  expect(failed).toHaveLength(1);
  expect(failed[0]).toMatchObject({ count: 2, details: { check: check.name, exitCode: 2 } });
  expect((await readCheck(check.id))?.failedAt).toEqual(failedAt);

  expect((await ping({ name: check.name, secret: ingest.secret })).status).toBe(200);

  const recovered = await alertsOf({ kind: "heartbeat_recovered", subjectId: check.id });
  expect(recovered).toHaveLength(1);
  expect(recovered[0]?.dedupeKey).toBe(buildAlertDedupeKey({
    kind: "heartbeat_recovered",
    subjectId: check.id,
    occurrenceId: `${check.id}:${failedAt?.getTime()}`,
  }));
  expect(await readCheck(check.id)).toMatchObject({ failedAt: null, lastStatus: HEARTBEAT_PING_STATUSES.OK });
});

test("a check that never pinged is missed after its first window, once per incident (R1, R2)", async () => {
  const { ingest } = await seedKeys();
  const check = await seedCheck({ apiKeyId: ingest.id, createdAt: new Date(Date.now() - OVERDUE_MS) });

  await runHeartbeatSweep({ now: new Date() });
  await runHeartbeatSweep({ now: new Date() });

  const firstMissedAt = (await readCheck(check.id))?.missedAt;
  const missed = await alertsOf({ kind: "heartbeat_missed", subjectId: check.id });

  expect(firstMissedAt).toBeInstanceOf(Date);
  expect(missed).toHaveLength(1);
  expect(missed[0]).toMatchObject({ count: 1, severity: ADMIN_ALERT_SEVERITIES.ERROR, details: { check: check.name } });

  expect((await ping({ name: check.name, secret: ingest.secret })).status).toBe(200);
  expect((await readCheck(check.id))?.missedAt).toBeNull();

  // The second incident: the job stops again after its ping.
  await runHeartbeatSweep({ now: new Date(Date.now() + OVERDUE_MS) });
  const secondMissedAt = (await readCheck(check.id))?.missedAt;
  expect(secondMissedAt?.getTime()).not.toBe(firstMissedAt?.getTime());

  expect((await ping({ name: check.name, secret: ingest.secret })).status).toBe(200);

  const [missedRows, recoveredRows] = await Promise.all([
    alertsOf({ kind: "heartbeat_missed", subjectId: check.id }),
    alertsOf({ kind: "heartbeat_recovered", subjectId: check.id }),
  ]);
  const incidentIds = [firstMissedAt, secondMissedAt].map((missedAt) => `${check.id}:${missedAt?.getTime()}`);

  expect(missedRows.map((row) => row.dedupeKey).sort()).toEqual(incidentIds
    .map((occurrenceId) => buildAlertDedupeKey({ kind: "heartbeat_missed", subjectId: check.id, occurrenceId }))
    .sort());
  expect(recoveredRows.map((row) => row.dedupeKey).sort()).toEqual(incidentIds
    .map((occurrenceId) => buildAlertDedupeKey({ kind: "heartbeat_recovered", subjectId: check.id, occurrenceId }))
    .sort());
  // The missed alerts stay unread.
  expect(missedRows.every((row) => row.readAt === null)).toBe(true);
});

test("a paused check stores pings, records no alert, and is never missed", async () => {
  const { ingest } = await seedKeys();
  const longAgo = new Date(Date.now() - OVERDUE_MS);
  const check = await seedCheck({ apiKeyId: ingest.id, createdAt: longAgo, pausedAt: longAgo });

  await runHeartbeatSweep({ now: new Date() });

  const failed = await ping({
    name: check.name,
    secret: ingest.secret,
    body: { status: HEARTBEAT_PING_STATUSES.FAIL, exitCode: 1 },
  });

  expect(failed.status).toBe(200);
  expect(await readCheck(check.id)).toMatchObject({
    lastStatus: HEARTBEAT_PING_STATUSES.FAIL,
    lastExitCode: 1,
    failedAt: null,
    missedAt: null,
  });
  expect((await readCheck(check.id))?.lastPingAt).toBeInstanceOf(Date);

  const alerts = await db
    .select({ value: count() })
    .from(adminAlertTable)
    .where(eq(adminAlertTable.subjectId, check.id));

  expect(alerts[0]?.value).toBe(0);
});

test("at the unread cap a repeat of an unread alert still counts, and a new code gets 429", async () => {
  const { ingest } = await seedKeys();
  const now = new Date();

  await mapInBatches({
    items: Array.from({ length: EXTERNAL_ALERT_UNREAD_CAP_PER_KEY - 1 }, (_, index) => `${ingest.id}:seed-${index}`),
    batchSize: 10,
    fn: (occurrenceId) => db.insert(adminAlertTable).values({
      kind: "external_alert",
      severity: ADMIN_ALERT_SEVERITIES.WARNING,
      dedupeKey: buildAlertDedupeKey({ kind: "external_alert", subjectId: ingest.id, occurrenceId }),
      subjectType: ADMIN_ALERT_KINDS.external_alert.subjectType,
      subjectId: ingest.id,
      count: 1,
      firstSeenAt: now,
      lastSeenAt: now,
    }),
  });

  const repeat = { severity: ADMIN_ALERT_SEVERITIES.ERROR, code: "repeat.me" };
  const ingestAlert = (body: unknown) => send<ProblemBody>({ method: "POST", path: ingestPath, secret: ingest.secret, body });

  // The last free slot.
  expect((await ingestAlert(repeat)).status).toBe(200);
  expect((await ingestAlert({ ...repeat, code: "new.code" })).status).toBe(429);
  expect(await ingestAlert(repeat)).toEqual({ status: 200, body: { recorded: true } });

  const rows = await alertsOf({ kind: "external_alert", subjectId: ingest.id });

  expect(rows).toHaveLength(EXTERNAL_ALERT_UNREAD_CAP_PER_KEY);
  expect(rows.find((row) => row.details?.code === repeat.code)?.count).toBe(2);
});

// The cap is a condition of the insert. A count read before the write let both requests take the slot.
test("two requests at the same time at one slot below the cap store only one new row", async () => {
  const { ingest } = await seedKeys();
  const now = new Date();

  await mapInBatches({
    items: Array.from({ length: EXTERNAL_ALERT_UNREAD_CAP_PER_KEY - 1 }, (_, index) => `${ingest.id}:race-${index}`),
    batchSize: 10,
    fn: (occurrenceId) => db.insert(adminAlertTable).values({
      kind: "external_alert",
      severity: ADMIN_ALERT_SEVERITIES.WARNING,
      dedupeKey: buildAlertDedupeKey({ kind: "external_alert", subjectId: ingest.id, occurrenceId }),
      subjectType: ADMIN_ALERT_KINDS.external_alert.subjectType,
      subjectId: ingest.id,
      count: 1,
      firstSeenAt: now,
      lastSeenAt: now,
    }),
  });

  const results = await Promise.all(["race.first", "race.second"].map((code) => ingestExternalAlert({
    keyId: ingest.id,
    body: { severity: ADMIN_ALERT_SEVERITIES.ERROR, code },
    now,
  })));

  expect(results.toSorted()).toEqual([
    INGEST_EXTERNAL_ALERT_RESULTS.CAP_REACHED,
    INGEST_EXTERNAL_ALERT_RESULTS.RECORDED,
  ].toSorted());
  expect(await alertsOf({ kind: "external_alert", subjectId: ingest.id })).toHaveLength(EXTERNAL_ALERT_UNREAD_CAP_PER_KEY);

  // Read, so these rows do not crowd the first page of unread alerts in the tests below.
  await db.update(adminAlertTable).set({ readAt: now }).where(eq(adminAlertTable.subjectId, ingest.id));
});

test("the alert list names the ingest key of an external alert", async () => {
  const { ingest } = await seedKeys();
  const code = uid("named");

  const sent = await send({ method: "POST", path: ingestPath, secret: ingest.secret, body: { severity: ADMIN_ALERT_SEVERITIES.WARNING, code } });

  expect(sent.status).toBe(200);

  // Narrow to this key: `lastSeenAt` has whole seconds, so other unread rows of this file can tie
  // with the new row, and the random id then decides if it is on the first page.
  const { alerts } = await listAdminAlerts({
    state: ADMIN_ALERT_LIST_STATES.UNREAD,
    limit: 100,
    subjectId: ingest.id,
    viewerUserId: "usr_alert_list_viewer",
  });
  const listed = alerts.find((alert) => alert.subjectId === ingest.id && alert.details?.code === code);
  const [key] = await db.select({ name: apiKeyTable.name }).from(apiKeyTable).where(eq(apiKeyTable.id, ingest.id));

  expect(listed?.subjectKeyName).toBe(key?.name);
});

test("an empty ping body is an ok ping, with or without a JSON content type", async () => {
  const { ingest } = await seedKeys();
  const pingPathFor = (name: string) => pathFor({ operationId: "adminPingHeartbeat", params: { name } });

  const withAndWithoutJsonType: Record<string, string>[] = [{ "content-type": "application/json" }, {}];

  for (const headers of withAndWithoutJsonType) {
    const check = await seedCheck({ apiKeyId: ingest.id });
    const response = await workerRequest({ path: pingPathFor(check.name), secret: ingest.secret, init: { method: "POST", headers } });

    expect(response.status).toBe(200);
    expect(await readCheck(check.id)).toMatchObject({ lastStatus: HEARTBEAT_PING_STATUSES.OK });
  }
});

test("a malformed ping body with a JSON content type is still refused", async () => {
  const { ingest } = await seedKeys();
  const check = await seedCheck({ apiKeyId: ingest.id });
  const response = await workerRequest({
    path: pathFor({ operationId: "adminPingHeartbeat", params: { name: check.name } }),
    secret: ingest.secret,
    init: { method: "POST", headers: { "content-type": "application/json" }, body: "{" },
  });

  expect(response.status).toBe(400);
  expect((await readCheck(check.id))?.lastPingAt).toBeNull();
});
