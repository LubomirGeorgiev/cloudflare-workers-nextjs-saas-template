import "server-only";

import { Hono } from "hono";

import { ADMIN_API_TAGS } from "@/api/admin/openapi-document";
import { adminOperation } from "@/api/admin/operation";
import { apiValidator } from "@/api/middleware/problem-json";
import { jsonResponse } from "@/api/openapi";
import type { ApiEnv } from "@/api/types";
import { loadConnectedApps } from "@/lib/oauth/load-connected-apps";
import { listOAuthApps, setOAuthAppVerified } from "@/lib/oauth/oauth-apps";
import { successSchema } from "@/schemas/api/common.schema";
import { ActionError } from "@/lib/action-error";
import { v } from "@/lib/validation";
import {
  adminListOAuthAppsQuerySchema,
  adminOAuthAppClientIdParamSchema,
  adminOAuthAppListSchema,
  adminOAuthAppSchema,
  adminSetOAuthAppVerifiedSchema,
} from "@/schemas/api/admin.schema";

type OAuthAppResponse = v.InferOutput<typeof adminOAuthAppSchema>;

type OAuthApp = NonNullable<Awaited<ReturnType<typeof setOAuthAppVerified>>>;

// Return both `verifiedAt` and `isVerified`, so clients do not have to derive one from the other.
function toOAuthAppResponse(app: OAuthApp): OAuthAppResponse {
  return {
    clientId: app.clientId,
    name: app.name,
    isVerified: app.verifiedAt !== null,
    registrationSource: app.registrationSource,
    redirectUris: app.redirectUris,
    verifiedAt: app.verifiedAt ? app.verifiedAt.toISOString() : null,
    createdAt: app.createdAt.toISOString(),
  };
}

export const adminOAuthAppRoutes = new Hono<ApiEnv>()
  .get(
    "/oauth-apps",
    ...adminOperation({
      operationId: "adminListOAuthApps",
      tags: [ADMIN_API_TAGS.oauthApps],
      summary: "List registered OAuth apps",
      description:
        "Lists every registered OAuth client, newest first, including self-registered (DCR) " +
        "clients. Unverified clients (`isVerified: false`) can request only a smaller set of " +
        "scopes.",
      scope: "admin:read",
      responses: {
        200: jsonResponse({ description: "A page of OAuth apps.", schema: adminOAuthAppListSchema }),
      },
    }),
    apiValidator("query", adminListOAuthAppsQuerySchema),
    async (c) => {
      const { page, pageSize } = c.req.valid("query");
      const { apps, totalCount } = await listOAuthApps({ page, pageSize });

      return c.json({
        apps: apps.map(toOAuthAppResponse),
        totalCount,
        page,
        pageSize,
        totalPages: Math.ceil(totalCount / pageSize),
      } satisfies v.InferOutput<typeof adminOAuthAppListSchema>);
    },
  )
  .put(
    "/oauth-apps/:clientId/verification",
    ...adminOperation({
      operationId: "adminSetOAuthAppVerified",
      tags: [ADMIN_API_TAGS.oauthApps],
      summary: "Verify or unverify an OAuth app",
      description:
        "Marks a registered OAuth client as verified or unverified, and returns the client. A " +
        "verified client can request every public scope, and `admin:*` scopes when an admin " +
        "approves it. Its DCR registration renews instead of expiring. Unverifying limits the scopes of future consent requests. It does not revoke " +
        "grants that users already approved.",
      scope: "admin:write",
      responses: {
        200: jsonResponse({ description: "The updated OAuth app.", schema: adminOAuthAppSchema }),
      },
    }),
    apiValidator("param", adminOAuthAppClientIdParamSchema),
    apiValidator("json", adminSetOAuthAppVerifiedSchema),
    async (c) => {
      const { clientId } = c.req.valid("param");
      const { isVerified } = c.req.valid("json");

      // The UPDATE returns null for an unknown client, so it gets 404 without a second query.
      const app = await setOAuthAppVerified({ clientId, isVerified });
      if (!app) {
        throw new ActionError("NOT_FOUND", "OAuth app not found");
      }

      return c.json(toOAuthAppResponse(app));
    },
  )
  .delete(
    "/oauth-apps/:clientId",
    ...adminOperation({
      operationId: "adminDeleteOAuthApp",
      tags: [ADMIN_API_TAGS.oauthApps],
      summary: "Delete an OAuth app",
      description:
        "Deletes a registered OAuth client for every user. All of its grants and tokens are " +
        "revoked, so every user who connected the app loses the connection at once. The client " +
        "can register again, and users must then give consent again. Returns 404 for an unknown " +
        "client. To disconnect the app from one user only, call adminRevokeUserConnectedApp.",
      scope: "admin:write",
      responses: {
        200: jsonResponse({ description: "The app was deleted.", schema: successSchema }),
      },
    }),
    apiValidator("param", adminOAuthAppClientIdParamSchema),
    async (c) => {
      const { deleteOAuthApp } = await loadConnectedApps();
      await deleteOAuthApp(c.req.valid("param").clientId);

      return c.json({ success: true as const });
    },
  );
