/// <reference types="@cloudflare/vitest-plugin/types" />

// The staff service behind `/admin/heartbeats`: which key may ping a check, the name rule, and
// the resume decision. `requireAdmin` and `requireVerifiedEmail` read cookies that the Workers test
// pool does not have, so the session is injected, as in admin-role-demotion.test.ts.

import { beforeEach, expect, test, vi } from "vitest";

const { authState } = vi.hoisted(() => {
  const authState: { current: unknown } = { current: null };

  return { authState };
});

vi.mock("@/utils/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/auth")>()),
  requireVerifiedEmail: async () => authState.current,
  requireAdmin: async () => authState.current,
}));

import { eq } from "drizzle-orm";

import { ROLES_ENUM } from "@/app/enums";
import { getDB } from "@/db";
import { adminAlertTable, apiKeyTable, heartbeatCheckTable, userTable } from "@/db/schema";
import { ADMIN_ALERTS_INGEST_SCOPE, ADMIN_OPERATOR_SCOPE_NAMES } from "@/lib/api/admin-scopes";
import {
  createHeartbeatCheck,
  listHeartbeatChecks,
  listIngestKeyOptions,
  setHeartbeatCheckPaused,
  updateHeartbeatCheck,
} from "@/lib/heartbeats/heartbeat-checks";
import { runHeartbeatSweep } from "@/lib/heartbeats/heartbeats";
import { seedKey, uid } from "./helpers/admin-api";

const db = getDB();
const INTERVAL_SECONDS = 60;
const GRACE_SECONDS = 60;
const DEADLINE_MS = (INTERVAL_SECONDS + GRACE_SECONDS) * 1000;

vi.spyOn(console, "error").mockImplementation(() => undefined);

async function signInAdmin(): Promise<string> {
  const userId = uid("usr");

  await db.insert(userTable).values({
    id: userId,
    email: `${userId}@example.com`,
    emailVerified: new Date(),
    role: ROLES_ENUM.ADMIN,
  });
  authState.current = { userId, user: { id: userId, role: ROLES_ENUM.ADMIN, emailVerified: new Date() } };

  return userId;
}

function checkInput(apiKeyId: string) {
  return { name: uid("check"), intervalSeconds: INTERVAL_SECONDS, graceSeconds: GRACE_SECONDS, apiKeyId };
}

async function readCheck(id: string) {
  const [check] = await db.select().from(heartbeatCheckTable).where(eq(heartbeatCheckTable.id, id));

  return check;
}

beforeEach(() => {
  authState.current = null;
});

test("the key picker and the create rule offer only the caller's own ingest-only keys", async () => {
  const otherAdmin = await signInAdmin();
  const othersKey = await seedKey({ userId: otherAdmin, scopes: [ADMIN_ALERTS_INGEST_SCOPE] });
  const userId = await signInAdmin();
  const [ingestKey, operatorKey] = await Promise.all([
    seedKey({ userId, scopes: [ADMIN_ALERTS_INGEST_SCOPE] }),
    seedKey({ userId, scopes: [...ADMIN_OPERATOR_SCOPE_NAMES] }),
  ]);

  expect((await listIngestKeyOptions()).map((option) => option.id)).toEqual([ingestKey.id]);

  for (const apiKeyId of [operatorKey.id, othersKey.id]) {
    await expect(createHeartbeatCheck(checkInput(apiKeyId))).rejects.toMatchObject({ code: "INPUT_PARSE_ERROR" });
  }

  const created = await createHeartbeatCheck(checkInput(ingestKey.id));
  const listed = (await listHeartbeatChecks()).find((check) => check.id === created.id);

  expect(listed).toMatchObject({ apiKeyId: ingestKey.id, keyName: "admin api integration", isKeyLive: true });
});

test("a taken name is a conflict", async () => {
  const userId = await signInAdmin();
  const key = await seedKey({ userId, scopes: [ADMIN_ALERTS_INGEST_SCOPE] });
  const input = checkInput(key.id);

  await createHeartbeatCheck(input);

  await expect(createHeartbeatCheck(input)).rejects.toMatchObject({ code: "CONFLICT" });
});

test("an edit keeps the key of another admin, and the list marks a revoked key", async () => {
  const owner = await signInAdmin();
  const ownersKey = await seedKey({ userId: owner, scopes: [ADMIN_ALERTS_INGEST_SCOPE] });
  const { id } = await createHeartbeatCheck(checkInput(ownersKey.id));

  await signInAdmin();
  await updateHeartbeatCheck({ checkId: id, ...checkInput(ownersKey.id), intervalSeconds: INTERVAL_SECONDS * 2 });

  expect(await readCheck(id)).toMatchObject({ apiKeyId: ownersKey.id, intervalSeconds: INTERVAL_SECONDS * 2 });

  await db.update(apiKeyTable).set({ revokedAt: new Date() }).where(eq(apiKeyTable.id, ownersKey.id));

  expect((await listHeartbeatChecks()).find((check) => check.id === id)?.isKeyLive).toBe(false);
});

test("a resumed check starts its clock at the resume, so it is not missed at once", async () => {
  const userId = await signInAdmin();
  const key = await seedKey({ userId, scopes: [ADMIN_ALERTS_INGEST_SCOPE] });
  const { id } = await createHeartbeatCheck(checkInput(key.id));
  const longAgo = new Date(Date.now() - DEADLINE_MS * 10);

  await db.update(heartbeatCheckTable).set({ createdAt: longAgo, lastPingAt: longAgo }).where(eq(heartbeatCheckTable.id, id));
  await setHeartbeatCheckPaused({ checkId: id, paused: true });
  await runHeartbeatSweep({ now: new Date() });

  expect((await readCheck(id))?.missedAt).toBeNull();

  const resumedAt = new Date();
  await setHeartbeatCheckPaused({ checkId: id, paused: false, now: resumedAt });
  await runHeartbeatSweep({ now: new Date(resumedAt.getTime() + 1000) });

  expect(await readCheck(id)).toMatchObject({ pausedAt: null, missedAt: null });
  expect((await readCheck(id))?.resumedAt).toBeInstanceOf(Date);

  // A second resume of an active check does not move the clock.
  await setHeartbeatCheckPaused({ checkId: id, paused: false, now: new Date(resumedAt.getTime() + DEADLINE_MS) });
  await runHeartbeatSweep({ now: new Date(resumedAt.getTime() + DEADLINE_MS + 2000) });

  expect((await readCheck(id))?.missedAt).toBeInstanceOf(Date);

  const missed = await db.select().from(adminAlertTable).where(eq(adminAlertTable.subjectId, id));
  expect(missed.map((alert) => alert.kind)).toEqual(["heartbeat_missed"]);
});
