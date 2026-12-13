import "server-only";

import { API_KEY_PREFIX_ADMIN } from "@/constants";
import { getDB } from "@/db";
import {
  apiKeyExpiryFromDays,
  issueApiKey,
  listOwnInternalApiKeys,
  revokeApiKey,
  type ApiKeySummary,
} from "@/lib/api-keys/api-keys";
import { deleteApiKeysByIds } from "@/lib/api-keys/delete-api-keys";
import { ActionError } from "@/lib/action-error";
import { ADMIN_ALERTS_INGEST_SCOPE, isAdminScope, isIngestScope, mixesIngestScope } from "@/lib/api/admin-scopes";
import type { CreateAdminApiKeySchema } from "@/schemas/admin-api-key.schema";
import { requireAdmin } from "@/utils/auth";

// The only code that writes an `admin:*` scope to a key: it passes the internal catalog to
// `issueApiKey`. `requireAdmin` is a cookie-session check. No REST or MCP operation creates these
// keys, so an admin credential cannot extend its own life without a person at a browser.

/**
 * A personal key (never team-scoped) carrying internal scopes. It is a normal API key in every
 * other respect — it counts against the owner's key limit and is revoked the same way — but it is
 * excluded from the owner-facing listings, so the admin panel is where its owner manages it.
 */
export async function createAdminApiKey(input: CreateAdminApiKeySchema) {
  await requireAdmin();

  // The catalog check lives here, not in the schema: the schema is shared with a client form, and
  // the internal catalog is `server-only`. A public scope is refused too — this door mints internal
  // credentials, and account settings is where a normal key is created.
  const unknown = input.scopes.filter((scope) => !isAdminScope(scope));

  if (unknown.length > 0) {
    throw new ActionError("INPUT_PARSE_ERROR", `Not an internal scope: ${unknown.join(", ")}`);
  }

  if (mixesIngestScope(input.scopes)) {
    throw new ActionError("INPUT_PARSE_ERROR", `${ADMIN_ALERTS_INGEST_SCOPE} must be the only scope of its key`);
  }

  // An expired machine key makes every check of that machine miss at the same time. Staff rotate
  // ingest keys by hand instead.
  if (input.scopes.some(isIngestScope) && input.expiresInDays !== undefined) {
    throw new ActionError("INPUT_PARSE_ERROR", `A key with ${ADMIN_ALERTS_INGEST_SCOPE} must never expire`);
  }

  return issueApiKey({
    teamId: null,
    name: input.name,
    scopes: input.scopes,
    expiresAt: apiKeyExpiryFromDays(input.expiresInDays),
    isAllowedScope: isAdminScope,
    keyPrefix: API_KEY_PREFIX_ADMIN,
  });
}

/**
 * The caller's own internal keys. Account settings and
 * `GET /api/v1/api-keys` do not show them, so the owner sees and revokes them on this page.
 */
export async function listAdminApiKeys(): Promise<ApiKeySummary[]> {
  await requireAdmin();

  return listOwnInternalApiKeys();
}

export async function revokeAdminApiKey({ keyId }: { keyId: string }): Promise<void> {
  await requireAdmin();

  await revokeApiKey({ keyId });
}

/**
 * Delete every internal key of a user, when `setUserRole` demotes them. Each chunk is marked
 * revoked before the delete, so a failed delete leaves it dead for the retention sweep. Not built
 * on `revokeApiKey`, which checks that the caller owns the key.
 */
export async function revokeInternalApiKeysForUser(userId: string): Promise<number> {
  const keys = await getDB().query.apiKeyTable.findMany({
    where: { userId },
    columns: { id: true, scopes: true },
  });

  const internalKeyIds = keys
    .filter((key) => key.scopes.some(isAdminScope))
    .map((key) => key.id);

  return deleteApiKeysByIds({ ids: internalKeyIds });
}
