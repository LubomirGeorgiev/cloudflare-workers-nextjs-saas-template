/// <reference types="@cloudflare/vitest-plugin/types" />

// The staff account operations through real requests against D1: credentials, key revoke, team
// rename, member removal, and OAuth app delete. Paths come from the internal document, so a fork
// that remounts the routes keeps the coverage.

import { expect, test } from "vitest";

import { SYSTEM_ROLES_ENUM } from "@/constants/team-roles";
import { getDB } from "@/db";
import { oauthAppTable, teamMembershipTable, teamTable, userTable } from "@/db/schema";
import { PROBLEM_BY_CODE } from "@/lib/api/errors";

import { pathFor, seedAdminKey, seedKey, send, uid } from "./helpers/admin-api";

const db = getDB();

async function seedUser(): Promise<string> {
  const userId = uid("usr");
  await db.insert(userTable).values({ id: userId, email: `${userId}@example.com`, emailVerified: new Date() });

  return userId;
}

async function seedAdminSecret(scopes?: string[]): Promise<string> {
  return (await seedAdminKey(scopes)).secret;
}

async function seedTeamWithMember() {
  const [ownerId, memberId] = await Promise.all([seedUser(), seedUser()]);
  const teamId = uid("team");
  await db.insert(teamTable).values({ id: teamId, name: "Before rename", slug: uid("slug") });
  await db.insert(teamMembershipTable).values([ownerId, memberId].map((userId, index) => ({
    id: uid("tmem"),
    teamId,
    userId,
    roleId: index === 0 ? SYSTEM_ROLES_ENUM.OWNER : SYSTEM_ROLES_ENUM.MEMBER,
    isSystemRole: 1,
    joinedAt: new Date(),
    isActive: 1,
  })));

  return { teamId, ownerId, memberId };
}

test("staff list a user's keys and teams, and revoke a key only for its owner", async () => {
  const secret = await seedAdminSecret();
  const { teamId, memberId } = await seedTeamWithMember();
  const otherUserId = await seedUser();
  const key = await seedKey({ userId: memberId, scopes: ["teams:read"], teamId });

  const credentials = await send({
    path: pathFor({ operationId: "adminGetUserCredentials", params: { userId: memberId } }),
    secret,
  });
  expect(credentials.status).toBe(200);
  expect(credentials.body.apiKeys).toEqual([expect.objectContaining({ id: key.id, teamId })]);
  expect(credentials.body.teams).toEqual([expect.objectContaining({ teamId, roleId: SYSTEM_ROLES_ENUM.MEMBER })]);
  expect(credentials.body.apiKeys).not.toContainEqual(expect.objectContaining({ keyHash: expect.anything() }));

  const wrongOwner = await send({
    method: "DELETE",
    path: pathFor({ operationId: "adminRevokeUserApiKey", params: { userId: otherUserId, keyId: key.id } }),
    secret,
  });
  expect(wrongOwner.status).toBe(PROBLEM_BY_CODE.NOT_FOUND.status);

  const revoked = await send({
    method: "DELETE",
    path: pathFor({ operationId: "adminRevokeUserApiKey", params: { userId: memberId, keyId: key.id } }),
    secret,
  });
  expect(revoked).toEqual({ status: 200, body: { success: true, teamId } });
  expect(await db.query.apiKeyTable.findFirst({ where: { id: key.id } })).toBeUndefined();
});

test("credentials of an unknown user are not found", async () => {
  const secret = await seedAdminSecret();

  const unknown = await send({
    path: pathFor({ operationId: "adminGetUserCredentials", params: { userId: uid("usr") } }),
    secret,
  });

  expect(unknown.status).toBe(PROBLEM_BY_CODE.NOT_FOUND.status);
});

test("staff rename a team and keep its slug", async () => {
  const secret = await seedAdminSecret();
  const { teamId } = await seedTeamWithMember();
  const before = await db.query.teamTable.findFirst({ where: { id: teamId } });

  const renamed = await send({
    method: "PATCH",
    path: pathFor({ operationId: "adminRenameTeam", params: { teamId } }),
    secret,
    body: { name: "  After rename  " },
  });
  const unknown = await send({
    method: "PATCH",
    path: pathFor({ operationId: "adminRenameTeam", params: { teamId: uid("team") } }),
    secret,
    body: { name: "Nobody" },
  });

  expect(renamed).toEqual({ status: 200, body: { id: teamId, name: "After rename", slug: before?.slug } });
  expect(unknown.status).toBe(PROBLEM_BY_CODE.NOT_FOUND.status);
});

test("staff remove a member but not an owner", async () => {
  const secret = await seedAdminSecret();
  const { teamId, ownerId, memberId } = await seedTeamWithMember();
  const removePath = (userId: string) =>
    pathFor({ operationId: "adminRemoveTeamMember", params: { teamId, userId } });

  const removed = await send({ method: "DELETE", path: removePath(memberId), secret });
  const owner = await send({ method: "DELETE", path: removePath(ownerId), secret });
  const again = await send({ method: "DELETE", path: removePath(memberId), secret });

  expect(removed).toEqual({ status: 200, body: { success: true } });
  expect(owner.status).toBe(PROBLEM_BY_CODE.FORBIDDEN.status);
  expect(again.status).toBe(PROBLEM_BY_CODE.NOT_FOUND.status);
  expect(await db.query.teamMembershipTable.findFirst({ where: { teamId, userId: memberId } })).toBeUndefined();
});

test("staff delete an OAuth app, and an unknown one is not found", async () => {
  const secret = await seedAdminSecret();
  const clientId = uid("client");
  await db.insert(oauthAppTable).values({
    clientId,
    name: "Integration app",
    redirectUris: ["https://example.com/callback"],
    registrationSource: "dcr",
  });
  const deletePath = pathFor({ operationId: "adminDeleteOAuthApp", params: { clientId } });

  const deleted = await send({ method: "DELETE", path: deletePath, secret });
  const again = await send({ method: "DELETE", path: deletePath, secret });

  expect(deleted).toEqual({ status: 200, body: { success: true } });
  expect(again.status).toBe(PROBLEM_BY_CODE.NOT_FOUND.status);
  expect(await db.query.oauthAppTable.findFirst({ where: { clientId } })).toBeUndefined();
});

test("a read-only staff key cannot change accounts", async () => {
  const secret = await seedAdminSecret(["admin:read"]);
  const { teamId } = await seedTeamWithMember();

  const renamed = await send({
    method: "PATCH",
    path: pathFor({ operationId: "adminRenameTeam", params: { teamId } }),
    secret,
    body: { name: "Refused" },
  });

  expect(renamed.status).toBe(PROBLEM_BY_CODE.FORBIDDEN.status);
});
