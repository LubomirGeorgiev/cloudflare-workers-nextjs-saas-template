import "server-only";

import { Hono } from "hono";

import { ADMIN_API_TAGS } from "@/api/admin/openapi-document";
import { adminOperation } from "@/api/admin/operation";
import { apiValidator } from "@/api/middleware/problem-json";
import { jsonResponse, preconditionFailedResponse } from "@/api/openapi";
import type { ApiEnv } from "@/api/types";
import { v } from "@/lib/validation";
import {
  getAdminUserSummary,
  listAdminUsers,
  setUserRole,
  type AdminUserPage,
  type AdminUserSummary,
} from "@/lib/admin/users";
import {
  banUser,
  listUserBanEvents,
  unbanUser,
  type BanUserResult,
  type UnbanUserResult,
  type UserBanEvent,
} from "@/lib/admin/user-ban";
import { getUserCredentials, revokeUserApiKey, revokeUserConnectedApp } from "@/lib/admin/user-credentials";
import { requirePrincipal } from "@/lib/api/principal";
import { successSchema } from "@/schemas/api/common.schema";
import {
  adminBanEventListSchema,
  adminBanResultSchema,
  adminBanUserBodySchema,
  adminListUsersQuerySchema,
  adminSetUserRoleSchema,
  adminUnbanResultSchema,
  adminRevokedApiKeySchema,
  adminUnbanUserBodySchema,
  adminUserApiKeyParamSchema,
  adminUserConnectedAppParamSchema,
  adminUserCredentialsSchema,
  adminUserIdParamSchema,
  adminUserListSchema,
  adminUserSchema,
} from "@/schemas/api/admin.schema";

// Map the service's `Date` fields to ISO strings once, here, for every handler.
function toUserResponse(user: AdminUserSummary): v.InferOutput<typeof adminUserSchema> {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    status: user.status,
    createdAt: user.createdAt.toISOString(),
    lastActiveAt: user.lastActiveAt ? user.lastActiveAt.toISOString() : null,
    bannedAt: user.bannedAt ? user.bannedAt.toISOString() : null,
  };
}

function toBanResultResponse(result: BanUserResult): v.InferOutput<typeof adminBanResultSchema> {
  return {
    userId: result.userId,
    bannedAt: result.bannedAt.toISOString(),
    alreadyBanned: result.alreadyBanned,
    revokedApiKeyCount: result.revokedApiKeyCount,
    revokedGrantCount: result.revokedGrantCount,
    revokedInvitationCount: result.revokedInvitationCount,
    cancelledSubscriptionCount: result.cancelledSubscriptionCount,
    subscriptionCancellationFailedCount: result.subscriptionCancellationFailedCount,
    noticeOutcome: result.noticeOutcome,
  };
}

function toUnbanResultResponse(
  result: UnbanUserResult,
): v.InferOutput<typeof adminUnbanResultSchema> {
  return {
    userId: result.userId,
    wasNotBanned: result.wasNotBanned,
    cancelledSubscriptionCount: result.cancelledSubscriptionCount,
    noticeOutcome: result.noticeOutcome,
  };
}

function toBanEventListResponse(
  events: UserBanEvent[],
): v.InferOutput<typeof adminBanEventListSchema> {
  return {
    events: events.map((event) => ({
      id: event.id,
      action: event.action,
      internalReason: event.internalReason,
      externalReason: event.externalReason,
      actorUserId: event.actorUserId,
      actorName: event.actorName,
      noticeQueuedAt: event.noticeQueuedAt ? event.noticeQueuedAt.toISOString() : null,
      cancelledSubscriptionCount: event.cancelledSubscriptionCount,
      createdAt: event.createdAt.toISOString(),
    })),
  };
}

function toUserCredentialsResponse(
  credentials: Awaited<ReturnType<typeof getUserCredentials>>,
): v.InferOutput<typeof adminUserCredentialsSchema> {
  return {
    apiKeys: credentials.apiKeys.map((key) => ({
      id: key.id,
      name: key.name,
      keyPrefix: key.keyPrefix,
      last4: key.last4,
      scopes: key.scopes,
      teamId: key.teamId,
      teamName: key.teamName,
      createdAt: key.createdAt.toISOString(),
      lastUsedAt: key.lastUsedAt ? key.lastUsedAt.toISOString() : null,
      expiresAt: key.expiresAt ? key.expiresAt.toISOString() : null,
    })),
    connectedApps: credentials.connectedApps.map((app) => ({
      grantId: app.grantId,
      clientId: app.clientId,
      name: app.name,
      isVerified: app.isVerified,
      scopes: app.scopes,
      // Milliseconds, as the provider stores them.
      grantedAt: app.grantedAt === null ? null : new Date(app.grantedAt).toISOString(),
    })),
    teams: credentials.teams.map((team) => ({
      teamId: team.teamId,
      teamName: team.teamName,
      teamSlug: team.teamSlug,
      roleId: team.roleId,
      roleName: team.roleName,
      isSystemRole: team.isSystemRole,
      isActive: team.isActive,
      joinedAt: team.joinedAt ? team.joinedAt.toISOString() : null,
    })),
  };
}

function toUserListResponse(page: AdminUserPage): v.InferOutput<typeof adminUserListSchema> {
  return {
    users: page.users.map(toUserResponse),
    totalCount: page.totalCount,
    page: page.page,
    pageSize: page.pageSize,
    totalPages: page.totalPages,
  };
}

export const adminUserRoutes = new Hono<ApiEnv>()
  .get(
    "/users",
    ...adminOperation({
      operationId: "adminListUsers",
      tags: [ADMIN_API_TAGS.users],
      summary: "List every user on the deployment",
      description:
        "Lists all user accounts on the deployment, newest first, with their role and email " +
        "verification status. You can filter by part of an email address. The list is not " +
        "limited to the caller's teams.",
      scope: "admin:read",
      responses: {
        200: jsonResponse({ description: "A page of users.", schema: adminUserListSchema }),
      },
    }),
    apiValidator("query", adminListUsersQuerySchema),
    async (c) => {
      return c.json(toUserListResponse(await listAdminUsers(c.req.valid("query"))));
    },
  )
  .get(
    "/users/:userId",
    ...adminOperation({
      operationId: "adminGetUser",
      tags: [ADMIN_API_TAGS.users],
      summary: "Get one user",
      description:
        "Returns one user account by id, with the same fields as adminListUsers. It does not " +
        "return credentials, passkeys, or sessions. For API keys, connected apps, and teams, " +
        "call adminGetUserCredentials.",
      scope: "admin:read",
      responses: {
        200: jsonResponse({ description: "The user.", schema: adminUserSchema }),
      },
    }),
    apiValidator("param", adminUserIdParamSchema),
    async (c) => {
      const { userId } = c.req.valid("param");

      return c.json(toUserResponse(await getAdminUserSummary({ userId })));
    },
  )
  .put(
    "/users/:userId/role",
    ...adminOperation({
      operationId: "adminSetUserRole",
      tags: [ADMIN_API_TAGS.users],
      summary: "Change a user's role",
      description:
        "Promotes a user to `admin` or demotes them to `user`, and returns the user. Demoting " +
        "revokes all of the user's internal API keys and every OAuth grant with an `admin:*` " +
        "scope. Sessions and cached bearer credentials update at once. If you demote yourself, " +
        "your next request with this credential fails, and the credential is revoked.",
      scope: "admin:write",
      responses: {
        200: jsonResponse({ description: "The updated user.", schema: adminUserSchema }),
        ...preconditionFailedResponse("The account is banned. Unban it before you promote it."),
      },
    }),
    apiValidator("param", adminUserIdParamSchema),
    apiValidator("json", adminSetUserRoleSchema),
    async (c) => {
      const { userId } = c.req.valid("param");
      const { role } = c.req.valid("json");

      return c.json(toUserResponse(await setUserRole({ userId, role })));
    },
  )
  .put(
    "/users/:userId/ban",
    ...adminOperation({
      operationId: "adminBanUser",
      tags: [ADMIN_API_TAGS.users],
      summary: "Ban a user",
      description:
        "Suspends one account. The user can no longer sign in. Effects:\n" +
        "- Revokes all sessions, API keys, and OAuth grants.\n" +
        "- Revokes the pending invitations the user sent.\n" +
        "- Cancels the Stripe subscription of each team the user owns, now and with no refund.\n" +
        "- Deletes no data, removes no team member, and transfers no ownership.\n\n" +
        "You cannot ban an `admin`. Change the role to `user` first. Banning a banned account " +
        "runs the revocations again, which fixes a failed cleanup step. It does not add an event " +
        "or send a second notice.\n\n" +
        "Fields:\n" +
        "- `internalReason` (required): for staff only. The user never sees it.\n" +
        "- `externalReason` (optional): the only text the user sees. Do not put internal notes " +
        "here.\n" +
        "- `sendEmail` (default true): emails a suspension notice, also when `externalReason` " +
        "is empty.",
      scope: "admin:write",
      responses: {
        200: jsonResponse({
          description: "What the ban revoked and cancelled, and whether a notice was queued.",
          schema: adminBanResultSchema,
        }),
        ...preconditionFailedResponse("The account is an admin, or it is the caller's own account."),
      },
    }),
    apiValidator("param", adminUserIdParamSchema),
    apiValidator("json", adminBanUserBodySchema),
    async (c) => {
      const { userId } = c.req.valid("param");

      return c.json(toBanResultResponse(await banUser({
        userId,
        ...c.req.valid("json"),
        actorUserId: requirePrincipal().userId,
      })));
    },
  )
  .post(
    // POST, not `DELETE /users/:userId/ban`: this needs a body, and proxies and clients often
    // drop a DELETE body.
    "/users/:userId/unban",
    ...adminOperation({
      operationId: "adminUnbanUser",
      tags: [ADMIN_API_TAGS.users],
      summary: "Lift a user's ban",
      description:
        "Lets a suspended account sign in again. Nothing else comes back:\n" +
        "- Revoked API keys and OAuth grants must be created again.\n" +
        "- Revoked invitations must be sent again.\n" +
        "- Cancelled subscriptions must be started again. Unused time is not credited.\n\n" +
        "Unbanning an account that is not banned changes nothing. `internalReason` is required " +
        "and for staff only. `externalReason` is optional, and is the only text the user sees. " +
        "`sendEmail` defaults to true.",
      scope: "admin:write",
      responses: {
        200: jsonResponse({
          description: "Whether the ban was lifted, and whether a notice was queued.",
          schema: adminUnbanResultSchema,
        }),
      },
    }),
    apiValidator("param", adminUserIdParamSchema),
    apiValidator("json", adminUnbanUserBodySchema),
    async (c) => {
      const { userId } = c.req.valid("param");

      return c.json(toUnbanResultResponse(await unbanUser({
        userId,
        ...c.req.valid("json"),
        actorUserId: requirePrincipal().userId,
      })));
    },
  )
  .get(
    "/users/:userId/ban-events",
    ...adminOperation({
      operationId: "adminListUserBanEvents",
      tags: [ADMIN_API_TAGS.users],
      summary: "List a user's ban history",
      description:
        "Returns the account's ban and unban events, newest first, up to a fixed limit. Events " +
        "are never deleted, so lifted bans still show their reason and author. On each event, " +
        "`internalReason` is for staff only. `externalReason` is the text of the notice email. " +
        "`noticeQueuedAt` is when that email was queued, not when it was delivered.",
      scope: "admin:read",
      responses: {
        200: jsonResponse({
          description: "The account's ban history, newest first.",
          schema: adminBanEventListSchema,
        }),
      },
    }),
    apiValidator("param", adminUserIdParamSchema),
    async (c) => {
      const { userId } = c.req.valid("param");

      return c.json(toBanEventListResponse(await listUserBanEvents({ userId })));
    },
  )
  .get(
    "/users/:userId/credentials",
    ...adminOperation({
      operationId: "adminGetUserCredentials",
      tags: [ADMIN_API_TAGS.users],
      summary: "List a user's API keys, connected apps, and teams",
      description:
        "Returns what can be revoked on one account, as on the admin user page:\n" +
        "- `apiKeys`: the usable personal and team API keys. No secret is returned. Revoke one " +
        "with adminRevokeUserApiKey.\n" +
        "- `connectedApps`: the OAuth apps that the user approved. Revoke one with " +
        "adminRevokeUserConnectedApp.\n" +
        "- `teams`: the user's team memberships. Remove one with adminRemoveTeamMember.\n" +
        "Returns 404 for an unknown user.",
      scope: "admin:read",
      responses: {
        200: jsonResponse({ description: "The user's credentials and teams.", schema: adminUserCredentialsSchema }),
      },
    }),
    apiValidator("param", adminUserIdParamSchema),
    async (c) => c.json(toUserCredentialsResponse(await getUserCredentials(c.req.valid("param")))),
  )
  .delete(
    "/users/:userId/api-keys/:keyId",
    ...adminOperation({
      operationId: "adminRevokeUserApiKey",
      tags: [ADMIN_API_TAGS.users],
      summary: "Revoke a user's API key",
      description:
        "Deletes one API key of the user, personal or team-scoped. The key stops working at " +
        "once. Get the id from adminGetUserCredentials. Returns 404 when the key does not exist " +
        "or belongs to another user. `teamId` is the team of a team-scoped key, or null.",
      scope: "admin:write",
      responses: {
        200: jsonResponse({ description: "The key was revoked.", schema: adminRevokedApiKeySchema }),
      },
    }),
    apiValidator("param", adminUserApiKeyParamSchema),
    async (c) => c.json(await revokeUserApiKey(c.req.valid("param"))),
  )
  .delete(
    "/users/:userId/connected-apps/:grantId",
    ...adminOperation({
      operationId: "adminRevokeUserConnectedApp",
      tags: [ADMIN_API_TAGS.users],
      summary: "Revoke a user's connected app",
      description:
        "Revokes one OAuth grant of the user, with its tokens. The app loses access to this " +
        "account at once, and must ask for consent again. Other users of the app keep their " +
        "grants. Get the `grantId` from adminGetUserCredentials. To remove the app for every " +
        "user, call adminDeleteOAuthApp.",
      scope: "admin:write",
      responses: {
        200: jsonResponse({ description: "The grant was revoked.", schema: successSchema }),
      },
    }),
    apiValidator("param", adminUserConnectedAppParamSchema),
    async (c) => c.json(await revokeUserConnectedApp(c.req.valid("param"))),
  );
