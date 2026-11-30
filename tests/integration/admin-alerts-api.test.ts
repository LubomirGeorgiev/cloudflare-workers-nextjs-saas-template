/// <reference types="@cloudflare/vitest-plugin/types" />

// The admin alert operations through real requests against D1: filters, the unread count, the
// read marks, and the scope guard. Paths come from the internal document, so a fork that remounts
// the routes keeps the coverage. Each test uses its own subject ids.

import { env } from "cloudflare:workers";
import { createExecutionContext } from "cloudflare:test";
import { and, count, eq, inArray, isNull } from "drizzle-orm";
import { expect, test, vi } from "vitest";

import { ROLES_ENUM, type UserRole } from "@/app/enums";
import { adminApiApp } from "@/api/admin";
import { adminApiDocument } from "@/api/admin/generated-document";
import { getDB } from "@/db";
import { adminAlertTable, apiKeyTable, userTable } from "@/db/schema";
import { DEFAULT_LOCALE } from "@/i18n/config";
import {
  ADMIN_ALERT_KINDS,
  ADMIN_ALERT_SEVERITIES,
  type AdminAlertKind,
  type AdminAlertSeverity,
} from "@/lib/admin-alerts/alert-kinds";
import {
  ADMIN_ALERT_BULK_READ_TARGETS,
  buildAlertDedupeKey,
  selectAlertHref,
} from "@/lib/admin-alerts/alert-rules";
import { recordAdminAlert } from "@/lib/admin-alerts/record-admin-alert";
import { deriveMcpTools } from "@/mcp/derive-tools";
import { generateApiKey } from "@/utils/api-key-format";
import { absoluteLocalizedUrl } from "@/utils/i18n-urls";

const db = getDB();
const ORIGIN = "https://example.com";

// The catalog names the alert operations declare. A fork that renames a scope renames this contract.
const READ_SCOPE = "admin:read";
const WRITE_SCOPE = "admin:write";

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

async function seedAlert(kind: AdminAlertKind, teamId?: string): Promise<string> {
  const subjectId = uid("subj");
  await recordAdminAlert({ kind, subjectId, teamId });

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

test("the four alert operations are admin MCP tools with the alert scopes", () => {
  expect(toolFor("adminListAlerts")).toMatchObject({ method: "GET", scope: READ_SCOPE });
  expect(toolFor("adminCountUnreadAlerts")).toMatchObject({ method: "GET", scope: READ_SCOPE });
  expect(toolFor("adminMarkAlertRead")).toMatchObject({ method: "POST", scope: WRITE_SCOPE });
  expect(toolFor("adminMarkAllAlertsRead")).toMatchObject({ method: "POST", scope: WRITE_SCOPE });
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

test("each operation needs its scope, and a non-admin is refused", async () => {
  const reader = await seedKey({ scopes: [READ_SCOPE] });
  const writer = await seedKey({ scopes: [WRITE_SCOPE] });
  const notAdmin = await seedKey({ scopes: [READ_SCOPE, WRITE_SCOPE], role: ROLES_ENUM.USER });
  const [kind] = KINDS;
  const alertId = await seedAlert(kind);

  const refusals = await Promise.all([
    send({ method: "POST", path: markReadPath(alertId), secret: reader.secret, body: { count: 1 } }),
    send({
      method: "POST",
      path: readAllPath,
      secret: reader.secret,
      body: { severity: ADMIN_ALERT_BULK_READ_TARGETS.ALL },
    }),
    send({ method: "GET", path: listPath, secret: writer.secret }),
    send({ method: "GET", path: unreadCountPath, secret: writer.secret }),
    send({ method: "GET", path: listPath, secret: notAdmin.secret }),
    send({ method: "POST", path: markReadPath(alertId), secret: notAdmin.secret, body: { count: 1 } }),
  ]);

  for (const refusal of refusals) {
    expect(refusal.status).toBe(403);
    expect(refusal.body.code).toBe("FORBIDDEN");
  }

  const [row] = await readStates([alertId]);
  expect(row?.readAt).toBeNull();
});
