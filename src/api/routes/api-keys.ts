import "server-only";

import { Hono } from "hono";

import { toIsoString, toNullableIsoString } from "@/utils/iso-timestamp";
import { apiValidator } from "@/api/middleware/problem-json";
import { apiOperation } from "@/api/operation";
import { API_TAGS } from "@/api/openapi-document";
import { jsonResponse } from "@/api/openapi";
import type { ApiEnv } from "@/api/types";
import {
  createApiKeyFromInput,
  listTeamApiKeys,
  listUserApiKeys,
  revokeApiKey,
  updateApiKeyScopes,
  type ApiKeySummary,
} from "@/lib/api-keys/api-keys";
import type { v } from "@/lib/validation";
import {
  apiKeyIdParamSchema,
  apiKeyListSchema,
  apiKeySchema,
  createdApiKeySchema,
  listApiKeysQuerySchema,
  updateApiKeyScopesBodySchema,
} from "@/schemas/api/api-keys.schema";
import { successSchema } from "@/schemas/api/common.schema";
import { createApiKeySchema } from "@/schemas/api-key.schema";

// Typed against the documented schema, so a field mismatch fails to compile.
function toApiKeyDto(key: ApiKeySummary): v.InferOutput<typeof apiKeySchema> {
  return {
    id: key.id,
    name: key.name,
    keyPrefix: key.keyPrefix,
    last4: key.last4,
    scopes: key.scopes,
    teamId: key.teamId,
    createdAt: toIsoString(key.createdAt),
    lastUsedAt: toNullableIsoString(key.lastUsedAt),
    expiresAt: toNullableIsoString(key.expiresAt),
  };
}

export const apiKeyRoutes = new Hono<ApiEnv>()
  .get(
    "/api-keys",
    ...apiOperation({
      operationId: "listApiKeys",
      tags: [API_TAGS.apiKeys],
      summary: "List API keys",
      description:
        "Lists the caller's personal API keys. With `teamId`, lists that team's keys instead, " +
        "which requires the `manage_api_keys` permission on the team. Revoked keys and key " +
        "secrets are not returned. " +
        "A team API key cannot call this account-level operation (403).",
      scope: "api-keys:read",
      audience: "account",
      responses: {
        200: jsonResponse({ description: "The matching API keys.", schema: apiKeyListSchema }),
      },
    }),
    apiValidator("query", listApiKeysQuerySchema),
    async (c) => {
      const { teamId } = c.req.valid("query");

      const keys = teamId ? await listTeamApiKeys({ teamId }) : await listUserApiKeys();

      return c.json(keys.map(toApiKeyDto));
    },
  )
  .post(
    "/api-keys",
    ...apiOperation({
      operationId: "createApiKey",
      tags: [API_TAGS.apiKeys],
      summary: "Create an API key",
      description:
        "Creates an API key for the caller, or for a team when `teamId` is given. The requested " +
        "scopes must be a subset of the calling credential's scopes. A team key cannot have " +
        "account-only scopes, and that error names them. Returns the key and its " +
        "`secret`. The `secret` is shown only once. " +
        "A team API key cannot call this account-level operation (403).",
      scope: "api-keys:write",
      audience: "account",
      responses: {
        201: jsonResponse({
          description: "The created key and its one-time secret.",
          schema: createdApiKeySchema,
        }),
      },
    }),
    apiValidator("json", createApiKeySchema),
    async (c) => {
      const created = await createApiKeyFromInput(c.req.valid("json"));

      return c.json({ key: toApiKeyDto(created.key), secret: created.secret }, 201);
    },
  )
  .patch(
    "/api-keys/:keyId",
    ...apiOperation({
      operationId: "updateApiKey",
      tags: [API_TAGS.apiKeys],
      summary: "Update an API key's scopes",
      description:
        "Replaces the scopes of an API key. Send the full list of scopes the key should have. " +
        "The new scopes must be a subset of the calling credential's scopes. The change applies " +
        "at once, also to the key that makes the call. Returns the updated key. Revoked keys and " +
        "keys of another account return 404. " +
        "A team API key cannot call this account-level operation (403).",
      scope: "api-keys:write",
      audience: "account",
      responses: {
        200: jsonResponse({ description: "The updated key.", schema: apiKeySchema }),
      },
    }),
    apiValidator("param", apiKeyIdParamSchema),
    apiValidator("json", updateApiKeyScopesBodySchema),
    async (c) => {
      const { keyId } = c.req.valid("param");
      const { scopes } = c.req.valid("json");

      return c.json(toApiKeyDto(await updateApiKeyScopes({ keyId, scopes })));
    },
  )
  .delete(
    "/api-keys/:keyId",
    ...apiOperation({
      operationId: "revokeApiKey",
      tags: [API_TAGS.apiKeys],
      summary: "Revoke an API key",
      description:
        "Revokes an API key at once, also when it is the key that makes the call. Keys of " +
        "another account return 404. " +
        "A team API key cannot call this account-level operation (403).",
      scope: "api-keys:write",
      audience: "account",
      responses: {
        200: jsonResponse({ description: "The key was revoked.", schema: successSchema }),
      },
    }),
    apiValidator("param", apiKeyIdParamSchema),
    async (c) => {
      return c.json(await revokeApiKey({ keyId: c.req.valid("param").keyId }));
    },
  );
