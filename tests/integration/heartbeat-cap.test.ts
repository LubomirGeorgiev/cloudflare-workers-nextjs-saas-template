/// <reference types="@cloudflare/vitest-plugin/types" />

// The check cap is in the create insert, and the missed sweep reads every check in pages, so a
// check above a lowered cap still gets its alert. The session is injected, as in heartbeat-checks.test.ts.

import { expect, test, vi } from "vitest";

const { authState } = vi.hoisted(() => {
  const authState: { current: unknown } = { current: null };

  return { authState };
});

vi.mock("@/utils/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/auth")>()),
  requireVerifiedEmail: async () => authState.current,
  requireAdmin: async () => authState.current,
}));

import { count, eq } from "drizzle-orm";

import { ROLES_ENUM } from "@/app/enums";
import { getDB } from "@/db";
import { adminAlertTable, heartbeatCheckTable, userTable } from "@/db/schema";
import { ADMIN_ALERTS_INGEST_SCOPE } from "@/lib/api/admin-scopes";
import { createHeartbeatCheck } from "@/lib/heartbeats/heartbeat-checks";
import { HEARTBEAT_CHECKS_MAX } from "@/lib/heartbeats/heartbeat-rules";
import { runHeartbeatSweep } from "@/lib/heartbeats/heartbeats";
import { mapInBatches } from "@/utils/map-in-batches";
import { seedKey, uid } from "./helpers/admin-api";

const db = getDB();
const INTERVAL_SECONDS = 60;
const GRACE_SECONDS = 60;
const SEED_BATCH_SIZE = 10;
// Sorts after every generated id, so the sweep reaches it only on its last page.
const LAST_CHECK_ID = "hbc_zzzzzzzzzzzzzzzzzzzzzzzz";

vi.spyOn(console, "error").mockImplementation(() => undefined);

test("the create insert refuses a check at the cap, and the sweep still covers a check above it", async () => {
  const userId = uid("usr");

  await db.insert(userTable).values({ id: userId, email: `${userId}@example.com`, emailVerified: new Date(), role: ROLES_ENUM.ADMIN });
  authState.current = { userId, user: { id: userId, role: ROLES_ENUM.ADMIN, emailVerified: new Date() } };

  const key = await seedKey({ userId, scopes: [ADMIN_ALERTS_INGEST_SCOPE] });
  const [existing] = await db.select({ value: count() }).from(heartbeatCheckTable);
  const freeSlots = HEARTBEAT_CHECKS_MAX - (existing?.value ?? 0);

  await mapInBatches({
    items: Array.from({ length: freeSlots }, () => uid("check")),
    batchSize: SEED_BATCH_SIZE,
    fn: (name) => db.insert(heartbeatCheckTable).values({
      name,
      intervalSeconds: INTERVAL_SECONDS,
      graceSeconds: GRACE_SECONDS,
      apiKeyId: key.id,
    }),
  });

  const input = { name: uid("check"), intervalSeconds: INTERVAL_SECONDS, graceSeconds: GRACE_SECONDS, apiKeyId: key.id };

  await expect(createHeartbeatCheck(input)).rejects.toMatchObject({ code: "CONFLICT" });

  // A row from before a lower cap: the insert above would refuse it now.
  const overdue = new Date(Date.now() - (INTERVAL_SECONDS + GRACE_SECONDS + 60) * 1000);

  await db.insert(heartbeatCheckTable).values({
    id: LAST_CHECK_ID,
    name: uid("check"),
    intervalSeconds: INTERVAL_SECONDS,
    graceSeconds: GRACE_SECONDS,
    apiKeyId: key.id,
    createdAt: overdue,
  });

  await runHeartbeatSweep({ now: new Date() });

  const [check] = await db.select().from(heartbeatCheckTable).where(eq(heartbeatCheckTable.id, LAST_CHECK_ID));
  const missed = await db.select().from(adminAlertTable).where(eq(adminAlertTable.subjectId, LAST_CHECK_ID));

  expect(check?.missedAt).toBeInstanceOf(Date);
  expect(missed.map((alert) => alert.kind)).toEqual(["heartbeat_missed"]);
});
