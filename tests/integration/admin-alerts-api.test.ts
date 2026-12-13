/// <reference types="@cloudflare/vitest-plugin/types" />

// The admin alert operations through real requests against D1: filters, the unread count, the
// read marks, and the scope guard. Paths come from the internal document, so a fork that remounts
// the routes keeps the coverage. Each test uses its own subject ids.

import { env } from "cloudflare:workers";
import { createExecutionContext } from "cloudflare:test";
import { and, count, eq, inArray, isNull } from "drizzle-orm";
import { expect, test, vi } from "vitest";

// The admin MCP endpoint is reached through the Worker entrypoint, which imports the page handler.
vi.mock("vinext/server/fetch-handler", () => ({ default: { fetch: vi.fn() } }));

import { ROLES_ENUM, type UserRole } from "@/app/enums";
import { adminApiApp } from "@/api/admin";
import { adminApiDocument } from "@/api/admin/generated-document";
import { ADMIN_MCP_PATH } from "@/constants";
import { getDB } from "@/db";
import { adminAlertCommentTable, adminAlertTable, apiKeyTable, userTable } from "@/db/schema";
import { DEFAULT_LOCALE } from "@/i18n/config";
import {
  ADMIN_ALERT_KINDS,
  ADMIN_ALERT_SEVERITIES,
  ADMIN_ALERT_SOURCES,
  type AdminAlertDetails,
  type AdminAlertKind,
  type AdminAlertSeverity,
  type AdminAlertSource,
} from "@/lib/admin-alerts/alert-kinds";
import {
  ADMIN_ALERT_COMMENT_FILTERS,
  ADMIN_ALERT_LAST_SEEN_WINDOWS,
  ADMIN_ALERT_SEARCH_MAX_LENGTH,
} from "@/lib/admin-alerts/alert-list-filter";
import {
  ADMIN_ALERT_BULK_READ_TARGETS,
  buildAlertDedupeKey,
  selectAdminAlertPath,
  selectAlertHref,
} from "@/lib/admin-alerts/alert-rules";
import { recordAdminAlert } from "@/lib/admin-alerts/record-admin-alert";
import { deriveMcpTools } from "@/mcp/derive-tools";
import { generateApiKey } from "@/utils/api-key-format";
import { absoluteLocalizedUrl } from "@/utils/i18n-urls";

const { default: worker } = await import("../../worker-entrypoint");

const db = getDB();
const ORIGIN = "https://example.com";

// The catalog names the alert operations declare. A fork that renames a scope renames this contract.
const READ_SCOPE = "admin:alerts:read";
const WRITE_SCOPE = "admin:alerts:write";
// The broad internal scopes must not reach an alert operation.
const BROAD_SCOPES = ["admin:read", "admin:write"];

const KINDS = Object.keys(ADMIN_ALERT_KINDS) as AdminAlertKind[];
const ERROR_KIND = kindWithSeverity(ADMIN_ALERT_SEVERITIES.ERROR);
const WARNING_KIND = kindWithSeverity(ADMIN_ALERT_SEVERITIES.WARNING);
const HAS_BOTH_SEVERITIES = ERROR_KIND !== undefined && WARNING_KIND !== undefined;

const tools = deriveMcpTools({ document: adminApiDocument() });

// A renamed operationId must fail the suite loudly, not skip it.
function toolFor(operationId: string) {
  const tool = tools.find((candidate) => candidate.operationId === operationId);

  if (!tool) {
    throw new Error(`No internal route is mounted for ${operationId}`);
  }

  return tool;
}

const listPath = toolFor("adminListAlerts").path;
const unreadCountPath = toolFor("adminCountUnreadAlerts").path;
const markReadPathTemplate = toolFor("adminMarkAlertRead").path;
const readAllPath = toolFor("adminMarkAllAlertsRead").path;

const READ_TOOL_IDS = ["adminListAlerts", "adminCountUnreadAlerts", "adminGetAlert", "adminListAlertComments"];
const WRITE_TOOL_IDS = [
  "adminMarkAlertRead",
  "adminMarkAllAlertsRead",
  "adminAddAlertComment",
  "adminEditAlertComment",
  "adminDeleteAlertComment",
];

// The store logs one line per alert by design; the tests do not need it on the console.
vi.spyOn(console, "error").mockImplementation(() => undefined);
vi.spyOn(console, "warn").mockImplementation(() => undefined);

interface AlertBody {
  id: string;
  kind: string;
  severity: string;
  title: string;
  subjectType: string;
  subjectId: string | null;
  teamId: string | null;
  readAt: string | null;
  adminUrl: string;
  alertUrl: string;
}

interface ResponseBody {
  code?: string;
  errors?: { in: string; pointer: string; code: string }[];
  alerts?: AlertBody[];
  nextCursor?: string | null;
  total?: number;
  id?: string;
  alreadyRead?: boolean;
  markedCount?: number;
}

let seq = 0;
function uid(prefix: string): string {
  seq += 1;
  return `${prefix}_${Date.now().toString(36)}_${seq}`;
}

function kindWithSource(source: AdminAlertSource): AdminAlertKind {
  const kind = KINDS.find((candidate) => ADMIN_ALERT_KINDS[candidate].source === source);

  if (!kind) {
    throw new Error(`No kind has the source ${source}`);
  }

  return kind;
}

function kindWithSeverity(severity: AdminAlertSeverity): AdminAlertKind | undefined {
  return KINDS.find((kind) => ADMIN_ALERT_KINDS[kind].severity === severity);
}

function markReadPath(alertId: string): string {
  return markReadPathTemplate.replace("{alertId}", encodeURIComponent(alertId));
}

/** Written straight to D1: `createAdminApiKey` needs a cookie session the Workers test pool cannot make. */
async function seedKey({
  scopes,
  role = ROLES_ENUM.ADMIN,
}: {
  scopes: string[];
  role?: UserRole;
}): Promise<{ secret: string; userId: string }> {
  const userId = uid("usr");
  const generated = await generateApiKey();

  await db.insert(userTable).values({
    id: userId,
    email: `${userId}@example.com`,
    emailVerified: new Date(),
    role,
  });
  await db.insert(apiKeyTable).values({
    id: uid("akey"),
    userId,
    name: "admin alerts integration",
    keyHash: generated.hash,
    keyPrefix: generated.prefix,
    last4: generated.last4,
    scopes,
  });

  return { secret: generated.secret, userId };
}

async function seedAlert(kind: AdminAlertKind, teamId?: string, details?: AdminAlertDetails): Promise<string> {
  const subjectId = uid("subj");
  await recordAdminAlert({ kind, subjectId, teamId, details });

  const [row] = await db
    .select({ id: adminAlertTable.id })
    .from(adminAlertTable)
    .where(eq(adminAlertTable.dedupeKey, buildAlertDedupeKey({ kind, subjectId })));

  if (!row) {
    throw new Error("seed alert was not stored");
  }

  return row.id;
}

async function readStates(ids: string[]) {
  return await db
    .select({ id: adminAlertTable.id, readAt: adminAlertTable.readAt, readByUserId: adminAlertTable.readByUserId })
    .from(adminAlertTable)
    .where(inArray(adminAlertTable.id, ids));
}

async function send({
  method,
  path,
  secret,
  body,
}: {
  method: "GET" | "POST";
  path: string;
  secret: string;
  body?: unknown;
}): Promise<{ status: number; body: ResponseBody }> {
  const response = await adminApiApp.fetch(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${secret}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
    createExecutionContext(),
  );

  return { status: response.status, body: (await response.json()) as ResponseBody };
}

test("the alert operations are admin MCP tools with the alert scopes", () => {
  expect(toolFor("adminListAlerts")).toMatchObject({ method: "GET", scope: READ_SCOPE });
  expect(toolFor("adminCountUnreadAlerts")).toMatchObject({ method: "GET", scope: READ_SCOPE });
  expect(toolFor("adminGetAlert")).toMatchObject({ method: "GET", scope: READ_SCOPE });
  expect(toolFor("adminListAlertComments")).toMatchObject({ method: "GET", scope: READ_SCOPE });
  expect(toolFor("adminMarkAlertRead")).toMatchObject({ method: "POST", scope: WRITE_SCOPE });
  expect(toolFor("adminMarkAllAlertsRead")).toMatchObject({ method: "POST", scope: WRITE_SCOPE });
  expect(toolFor("adminAddAlertComment")).toMatchObject({ method: "POST", scope: WRITE_SCOPE });
  expect(toolFor("adminEditAlertComment")).toMatchObject({ method: "PATCH", scope: WRITE_SCOPE });
  expect(toolFor("adminDeleteAlertComment")).toMatchObject({ method: "DELETE", scope: WRITE_SCOPE });
});

test.runIf(HAS_BOTH_SEVERITIES)("the list filters on severity and state, and links each subject", async () => {
  const { secret } = await seedKey({ scopes: [READ_SCOPE, WRITE_SCOPE] });
  const errorId = await seedAlert(ERROR_KIND as AdminAlertKind);
  const readErrorId = await seedAlert(ERROR_KIND as AdminAlertKind);
  const warningId = await seedAlert(WARNING_KIND as AdminAlertKind);

  await send({ method: "POST", path: markReadPath(readErrorId), secret, body: { count: 1 } });

  const unreadErrors = await send({
    method: "GET",
    path: `${listPath}?severity=${ADMIN_ALERT_SEVERITIES.ERROR}&state=unread&limit=100`,
    secret,
  });

  expect(unreadErrors.status).toBe(200);
  const ids = unreadErrors.body.alerts?.map((alert) => alert.id) ?? [];
  expect(ids).toContain(errorId);
  expect(ids).not.toContain(readErrorId);
  expect(ids).not.toContain(warningId);

  const errorAlert = unreadErrors.body.alerts?.find((alert) => alert.id === errorId);
  expect(errorAlert).toMatchObject({
    kind: ERROR_KIND,
    severity: ADMIN_ALERT_SEVERITIES.ERROR,
    title: ADMIN_ALERT_KINDS[ERROR_KIND as AdminAlertKind].title,
    readAt: null,
    alertUrl: absoluteLocalizedUrl({ pathname: selectAdminAlertPath(errorId), locale: DEFAULT_LOCALE }),
    adminUrl: absoluteLocalizedUrl({
      pathname: selectAlertHref({
        subjectType: ADMIN_ALERT_KINDS[ERROR_KIND as AdminAlertKind].subjectType,
        subjectId: errorAlert?.subjectId ?? null,
      }),
      locale: DEFAULT_LOCALE,
    }),
  });

  const read = await send({ method: "GET", path: `${listPath}?state=read&limit=100`, secret });
  expect(read.body.alerts?.map((alert) => alert.id)).toContain(readErrorId);
  expect(read.body.alerts?.every((alert) => alert.readAt !== null)).toBe(true);
});

test("the list filters on the team", async () => {
  const { secret } = await seedKey({ scopes: [READ_SCOPE] });
  const teamId = uid("team");
  const [kind] = KINDS;
  const teamAlertId = await seedAlert(kind, teamId);
  await seedAlert(kind);

  const response = await send({ method: "GET", path: `${listPath}?teamId=${teamId}&limit=100`, secret });

  expect(response.status).toBe(200);
  expect(response.body.alerts?.map((alert) => alert.id)).toEqual([teamAlertId]);
  expect(response.body.alerts?.[0]?.teamId).toBe(teamId);
});

test("the list takes the source, kind, subject, comment, last seen, and search filters", async () => {
  const { secret, userId } = await seedKey({ scopes: [READ_SCOPE] });
  const run = uid("run");
  const internalKind = kindWithSource(ADMIN_ALERT_SOURCES.INTERNAL);
  const externalKind = kindWithSource(ADMIN_ALERT_SOURCES.EXTERNAL);
  const internalId = await seedAlert(internalKind, undefined, { run });
  const externalId = await seedAlert(externalKind, undefined, { run });
  await db.insert(adminAlertCommentTable).values({
    alertId: externalId,
    userId,
    body: `@[${userId}] ${run}`,
    mentionedUserIds: [userId],
  });
  const [external] = await db
    .select({ subjectId: adminAlertTable.subjectId })
    .from(adminAlertTable)
    .where(eq(adminAlertTable.id, externalId));

  const ids = async (query: Record<string, string>) => {
    const response = await send({
      method: "GET",
      path: `${listPath}?${new URLSearchParams({ q: run, limit: "100", ...query }).toString()}`,
      secret,
    });

    expect(response.status).toBe(200);
    return response.body.alerts?.map((alert) => alert.id) ?? [];
  };

  expect((await ids({})).toSorted()).toEqual([internalId, externalId].toSorted());
  expect(await ids({ source: ADMIN_ALERT_SOURCES.EXTERNAL })).toEqual([externalId]);
  expect(await ids({ kind: internalKind })).toEqual([internalId]);
  expect(await ids({ subjectId: external?.subjectId ?? "" })).toEqual([externalId]);
  // "Me" is the user of the credential.
  expect(await ids({ comments: ADMIN_ALERT_COMMENT_FILTERS.MENTIONS_ME })).toEqual([externalId]);
  expect((await ids({ lastSeen: ADMIN_ALERT_LAST_SEEN_WINDOWS.DAY })).toSorted()).toEqual([internalId, externalId].toSorted());
  expect(await ids({ q: internalId })).toEqual([internalId]);
});

test("the list refuses a filter value that is not in its contract", async () => {
  const { secret } = await seedKey({ scopes: [READ_SCOPE] });

  for (const [field, value] of [
    ["q", "x".repeat(ADMIN_ALERT_SEARCH_MAX_LENGTH + 1)],
    ["source", "elsewhere"],
    ["kind", "no_such_kind"],
    ["comments", "mentions_you"],
    ["lastSeen", "1y"],
  ] as const) {
    const response = await send({ method: "GET", path: `${listPath}?${field}=${value}`, secret });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe("INPUT_PARSE_ERROR");
    expect(response.body.errors?.map((error) => error.pointer)).toContain(`/${field}`);
  }
});

test("the list tool and the read-all tool take the new filters as arguments", () => {
  const filters = ["q", "source", "kind", "subjectId", "comments", "lastSeen"];

  for (const operationId of ["adminListAlerts", "adminMarkAllAlertsRead"]) {
    const properties = Object.keys(toolFor(operationId).inputSchema.properties ?? {});

    expect(properties).toEqual(expect.arrayContaining(filters));
  }
  expect(toolFor("adminMarkAllAlertsRead").inputSchema.required).toEqual(["severity"]);
});

test("the list pages with a cursor and refuses a limit out of range", async () => {
  const { secret } = await seedKey({ scopes: [READ_SCOPE] });
  const [kind] = KINDS;
  await seedAlert(kind);
  await seedAlert(kind);

  const first = await send({ method: "GET", path: `${listPath}?limit=1`, secret });

  expect(first.status).toBe(200);
  expect(first.body.alerts).toHaveLength(1);
  expect(typeof first.body.nextCursor).toBe("string");

  const second = await send({
    method: "GET",
    path: `${listPath}?limit=1&cursor=${encodeURIComponent(first.body.nextCursor ?? "")}`,
    secret,
  });

  expect(second.body.alerts).toHaveLength(1);
  expect(second.body.alerts?.[0]?.id).not.toBe(first.body.alerts?.[0]?.id);

  const refused = await send({ method: "GET", path: `${listPath}?limit=0`, secret });

  expect(refused.status).toBe(400);
  expect(refused.body.code).toBe("INPUT_PARSE_ERROR");
  expect(refused.body.errors?.map((error) => error.pointer)).toContain("/limit");
});

test("the unread count matches the unread rows in D1", async () => {
  const { secret } = await seedKey({ scopes: [READ_SCOPE] });
  const [kind] = KINDS;
  await seedAlert(kind);

  const [[total], [errors]] = await Promise.all([
    db.select({ value: count() }).from(adminAlertTable).where(isNull(adminAlertTable.readAt)),
    db.select({ value: count() }).from(adminAlertTable).where(and(
      isNull(adminAlertTable.readAt),
      eq(adminAlertTable.severity, ADMIN_ALERT_SEVERITIES.ERROR),
    )),
  ]);

  const response = await send({ method: "GET", path: unreadCountPath, secret });

  expect(response.status).toBe(200);
  expect(response.body).toEqual({ total: total?.value, errors: errors?.value });
});

test("marking one alert read records the caller, is safe to repeat, and 404s an unknown id", async () => {
  const { secret, userId } = await seedKey({ scopes: [WRITE_SCOPE] });
  const [kind] = KINDS;
  const alertId = await seedAlert(kind);

  const marked = await send({ method: "POST", path: markReadPath(alertId), secret, body: { count: 1 } });

  expect(marked.status).toBe(200);
  expect(marked.body).toEqual({ id: alertId, alreadyRead: false });

  const repeated = await send({ method: "POST", path: markReadPath(alertId), secret, body: { count: 1 } });

  expect(repeated.body).toEqual({ id: alertId, alreadyRead: true });

  const [row] = await readStates([alertId]);
  expect(row?.readAt).not.toBeNull();
  expect(row?.readByUserId).toBe(userId);

  const missing = await send({
    method: "POST",
    path: markReadPath(uid("aal_missing")),
    secret,
    body: { count: 1 },
  });

  expect(missing.status).toBe(404);
  expect(missing.body.code).toBe("NOT_FOUND");
});

test("marking one alert read with a stale count returns a conflict and keeps it unread", async () => {
  const { secret } = await seedKey({ scopes: [WRITE_SCOPE] });
  const [kind] = KINDS;
  const subjectId = uid("subj");
  await recordAdminAlert({ kind, subjectId });
  await recordAdminAlert({ kind, subjectId });
  const [alert] = await db
    .select({ id: adminAlertTable.id })
    .from(adminAlertTable)
    .where(eq(adminAlertTable.dedupeKey, buildAlertDedupeKey({ kind, subjectId })));
  const alertId = alert?.id ?? "";

  const stale = await send({ method: "POST", path: markReadPath(alertId), secret, body: { count: 1 } });

  expect(stale.status).toBe(409);
  expect(stale.body.code).toBe("CONFLICT");
  expect((await readStates([alertId]))[0]?.readAt).toBeNull();

  const missingCount = await send({ method: "POST", path: markReadPath(alertId), secret, body: {} });

  expect(missingCount.status).toBe(400);
  expect(missingCount.body.code).toBe("INPUT_PARSE_ERROR");
});

test.runIf(HAS_BOTH_SEVERITIES)("read-all needs a target, then marks one severity or every alert", async () => {
  const { secret, userId } = await seedKey({ scopes: [WRITE_SCOPE] });
  const errorId = await seedAlert(ERROR_KIND as AdminAlertKind);
  const warningId = await seedAlert(WARNING_KIND as AdminAlertKind);

  const refused = await Promise.all([
    send({ method: "POST", path: readAllPath, secret, body: {} }),
    send({ method: "POST", path: readAllPath, secret, body: { severity: "info" } }),
    send({ method: "POST", path: readAllPath, secret, body: { severity: ADMIN_ALERT_BULK_READ_TARGETS.ALL, x: 1 } }),
  ]);

  for (const refusal of refused) {
    expect(refusal.status).toBe(400);
    expect(refusal.body.code).toBe("INPUT_PARSE_ERROR");
  }
  expect((await readStates([errorId, warningId])).every((row) => row.readAt === null)).toBe(true);

  const warnings = await send({
    method: "POST",
    path: readAllPath,
    secret,
    body: { severity: ADMIN_ALERT_SEVERITIES.WARNING },
  });

  expect(warnings.status).toBe(200);
  expect(warnings.body.markedCount).toBeGreaterThanOrEqual(1);

  const afterWarnings = await readStates([errorId, warningId]);
  expect(afterWarnings.find((row) => row.id === warningId)?.readByUserId).toBe(userId);
  expect(afterWarnings.find((row) => row.id === errorId)?.readAt).toBeNull();

  const all = await send({ method: "POST", path: readAllPath, secret, body: { severity: ADMIN_ALERT_BULK_READ_TARGETS.ALL } });

  expect(all.body.markedCount).toBeGreaterThanOrEqual(1);
  const afterAll = await readStates([errorId]);
  expect(afterAll[0]?.readByUserId).toBe(userId);
});

test("read-all takes the list filters in the body, and `mentions_me` means the credential user", async () => {
  const { secret, userId } = await seedKey({ scopes: [WRITE_SCOPE] });
  const run = uid("run");
  const internalKind = kindWithSource(ADMIN_ALERT_SOURCES.INTERNAL);
  const externalKind = kindWithSource(ADMIN_ALERT_SOURCES.EXTERNAL);
  const internalId = await seedAlert(internalKind, undefined, { run });
  const externalId = await seedAlert(externalKind, undefined, { run });
  await db.insert(adminAlertCommentTable).values({
    alertId: externalId,
    userId,
    body: `@[${userId}] ${run}`,
    mentionedUserIds: [userId],
  });
  const [external] = await db
    .select({ subjectId: adminAlertTable.subjectId })
    .from(adminAlertTable)
    .where(eq(adminAlertTable.id, externalId));

  const filtered = await send({
    method: "POST",
    path: readAllPath,
    secret,
    body: {
      severity: ADMIN_ALERT_BULK_READ_TARGETS.ALL,
      q: `  ${run} `,
      source: ADMIN_ALERT_SOURCES.EXTERNAL,
      kind: externalKind,
      subjectId: external?.subjectId ?? "",
      comments: ADMIN_ALERT_COMMENT_FILTERS.MENTIONS_ME,
      lastSeen: ADMIN_ALERT_LAST_SEEN_WINDOWS.DAY,
    },
  });

  expect(filtered.status).toBe(200);
  expect(filtered.body.markedCount).toBe(1);
  const states = await readStates([internalId, externalId]);
  expect(states.find((row) => row.id === externalId)?.readByUserId).toBe(userId);
  expect(states.find((row) => row.id === internalId)?.readAt).toBeNull();

  const rest = await send({
    method: "POST",
    path: readAllPath,
    secret,
    body: { severity: ADMIN_ALERT_BULK_READ_TARGETS.ALL, q: run },
  });

  expect(rest.body.markedCount).toBe(1);
  expect((await readStates([internalId]))[0]?.readAt).not.toBeNull();
});

test("read-all refuses a filter value that is not in the list contract, and changes nothing", async () => {
  const { secret } = await seedKey({ scopes: [WRITE_SCOPE] });
  const [kind] = KINDS;
  const alertId = await seedAlert(kind);

  for (const [field, value] of [
    ["q", "x".repeat(ADMIN_ALERT_SEARCH_MAX_LENGTH + 1)],
    ["source", "elsewhere"],
    ["kind", "no_such_kind"],
    ["comments", "mentions_you"],
    ["lastSeen", "1y"],
    ["state", "unread"],
  ] as const) {
    const response = await send({
      method: "POST",
      path: readAllPath,
      secret,
      body: { severity: ADMIN_ALERT_BULK_READ_TARGETS.ALL, [field]: value },
    });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe("INPUT_PARSE_ERROR");
  }
  expect((await readStates([alertId]))[0]?.readAt).toBeNull();
});

test("a read key lists and counts, but cannot mark an alert read", async () => {
  const reader = await seedKey({ scopes: [READ_SCOPE] });
  const [kind] = KINDS;
  const alertId = await seedAlert(kind);

  const [list, unreadCount] = await Promise.all([
    send({ method: "GET", path: listPath, secret: reader.secret }),
    send({ method: "GET", path: unreadCountPath, secret: reader.secret }),
  ]);

  expect(list.status).toBe(200);
  expect(unreadCount.status).toBe(200);

  const refusals = await Promise.all([
    send({ method: "POST", path: markReadPath(alertId), secret: reader.secret, body: { count: 1 } }),
    send({
      method: "POST",
      path: readAllPath,
      secret: reader.secret,
      body: { severity: ADMIN_ALERT_BULK_READ_TARGETS.ALL },
    }),
  ]);

  expectForbidden(refusals);
  expect((await readStates([alertId]))[0]?.readAt).toBeNull();
});

test("a write key, the broad admin scopes, and a non-admin cannot reach the alerts", async () => {
  const writer = await seedKey({ scopes: [WRITE_SCOPE] });
  const broad = await seedKey({ scopes: BROAD_SCOPES });
  const notAdmin = await seedKey({ scopes: [READ_SCOPE, WRITE_SCOPE], role: ROLES_ENUM.USER });
  const [kind] = KINDS;
  const alertId = await seedAlert(kind);

  const refusals = await Promise.all([
    send({ method: "GET", path: listPath, secret: writer.secret }),
    send({ method: "GET", path: unreadCountPath, secret: writer.secret }),
    ...[broad, notAdmin].flatMap(({ secret }) => [
      send({ method: "GET", path: listPath, secret }),
      send({ method: "GET", path: unreadCountPath, secret }),
      send({ method: "POST", path: markReadPath(alertId), secret, body: { count: 1 } }),
      send({ method: "POST", path: readAllPath, secret, body: { severity: ADMIN_ALERT_BULK_READ_TARGETS.ALL } }),
    ]),
  ]);

  expectForbidden(refusals);
  expect((await readStates([alertId]))[0]?.readAt).toBeNull();
});

// The real `tools/list` on the admin MCP endpoint, so the test covers `isReachable` as shipped.
test("the admin MCP server shows each alert tool only to a credential with its alert scope", async () => {
  const [reader, writer, broad] = await Promise.all([
    seedKey({ scopes: [READ_SCOPE] }),
    seedKey({ scopes: [WRITE_SCOPE] }),
    seedKey({ scopes: BROAD_SCOPES }),
  ]);
  const alertToolNames = (operationIds: string[]) => operationIds.map((id) => toolFor(id).name);
  const allAlertTools = alertToolNames([...READ_TOOL_IDS, ...WRITE_TOOL_IDS]);

  const [readerTools, writerTools, broadTools] = await Promise.all(
    [reader, writer, broad].map(async ({ secret }) => {
      const names = await listAdminToolNames(secret);

      return names.filter((name) => allAlertTools.includes(name)).sort();
    }),
  );

  expect(readerTools).toEqual(alertToolNames(READ_TOOL_IDS).sort());
  expect(writerTools).toEqual(alertToolNames(WRITE_TOOL_IDS).sort());
  expect(broadTools).toEqual([]);
});

async function listAdminToolNames(secret: string): Promise<string[]> {
  const response = await worker.fetch(
    new Request(`${ORIGIN}${ADMIN_MCP_PATH}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${secret}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    }),
    env,
    createExecutionContext(),
  );

  expect(response.status).toBe(200);

  // The stateless transport answers over SSE; one exchange carries exactly one message frame.
  const line = (await response.text()).split("\n").find((candidate) => candidate.startsWith("data: "));
  const message = JSON.parse(line?.slice("data: ".length) ?? "{}") as { result?: { tools?: { name: string }[] } };

  return (message.result?.tools ?? []).map((tool) => tool.name);
}

function expectForbidden(responses: { status: number; body: ResponseBody }[]): void {
  for (const response of responses) {
    expect(response.status).toBe(403);
    expect(response.body.code).toBe("FORBIDDEN");
  }
}
