import "server-only";

import { eq } from "drizzle-orm";

import {
  API_KEY_PREFIX_LIVE,
  DAY_IN_MS,
  MAX_API_KEYS_PER_TEAM,
  MAX_API_KEYS_PER_USER,
} from "@/constants";
import { TEAM_PERMISSIONS } from "@/constants/team-roles";
import { getDB } from "@/db";
import { apiKeyTable } from "@/db/schema";
import { ActionError } from "@/lib/action-error";
import { deleteApiKeysByIds } from "@/lib/api-keys/delete-api-keys";
import { LIVE_API_KEY_SQL, isLiveApiKey } from "@/lib/api-keys/liveness";
import { assertAccountAudience, getBearerPrincipal } from "@/lib/api/principal";
import { toGrantedScopes, type GrantedScope } from "@/lib/api/admin-scopes";
import { isApiScope, scopesForAudience, type ApiScope } from "@/lib/api/scopes";
import { didInsert, toUnixSeconds } from "@/lib/teams/team-writes";
import type { CreateApiKeySchema } from "@/schemas/api-key.schema";
import { generateApiKey } from "@/utils/api-key-format";
import { requireVerifiedEmail } from "@/utils/auth";
import { deleteApiKeyCache } from "@/utils/kv-api-key";
import { createRandomId } from "@/utils/random-token";
import { requireTeamPermission } from "@/utils/team-auth";


// Prose, not a catalog key: only machine callers get this, as the RFC 9457 `detail`.
const ESCALATION_DETAIL =
  "An API key can only have scopes that the calling credential has. Remove the other scopes.";

// Safe for clients: leaves out `keyHash`. No column stores the secret.
export interface ApiKeySummary {
  id: string;
  name: string;
  keyPrefix: string;
  last4: string;
  /** Only the scopes the key can actually exercise; `toSummary` narrows the stored row. */
  scopes: GrantedScope[];
  teamId: string | null;
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
}

interface CreatedApiKey {
  key: ApiKeySummary;
  /** Returned exactly once, at creation; it is never recoverable afterwards. */
  secret: string;
}

interface CreateApiKeyParams {
  teamId?: string | null;
  name: string;
  scopes: string[];
  expiresAt?: Date | null;
}

interface IssueApiKeyParams extends CreateApiKeyParams {
  /**
   * The scope catalog for this caller. The public and admin callers share the creation rules, and
   * differ only in this check and the key prefix.
   */
  isAllowedScope: (scope: string) => scope is GrantedScope;
  keyPrefix: string;
}

const SUMMARY_COLUMNS = {
  id: true,
  name: true,
  keyPrefix: true,
  last4: true,
  scopes: true,
  teamId: true,
  createdAt: true,
  lastUsedAt: true,
  expiresAt: true,
  revokedAt: true,
} as const;

type ApiKeyRow = Omit<ApiKeySummary, "scopes"> & { scopes: string[]; revokedAt: Date | null };

// Filter as the principal resolver does, so an older team key shows only the scopes it can use.
function toSummary(row: ApiKeyRow): ApiKeySummary {
  return {
    id: row.id,
    name: row.name,
    keyPrefix: row.keyPrefix,
    last4: row.last4,
    scopes: scopesForAudience({ scopes: toGrantedScopes(row.scopes), teamId: row.teamId }),
    teamId: row.teamId,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    expiresAt: row.expiresAt,
  };
}

// An unknown scope would be stored and never do anything. Reject it, and remove duplicates.
function assertValidScopes({
  scopes,
  isAllowedScope,
}: {
  scopes: string[];
  isAllowedScope: (scope: string) => scope is GrantedScope;
}): GrantedScope[] {
  const unique = Array.from(new Set(scopes));

  if (unique.length === 0) {
    throw new ActionError("INPUT_PARSE_ERROR", { key: "Client.Settings.ApiKeys.errorScopesRequired" });
  }

  // Treat a scope from another catalog like a typo, so a public error does not reveal admin scopes.
  const valid = unique.filter(isAllowedScope);

  if (valid.length !== unique.length) {
    throw new ActionError("INPUT_PARSE_ERROR", { key: "Client.Settings.ApiKeys.errorInvalidScope" });
  }

  return valid;
}

// A team key cannot use account-level scopes (`scopesForAudience`). Reject them instead of dropping
// them, so the caller does not get a weaker key than it asked for.
function assertScopesFitAudience({
  scopes,
  teamId,
}: {
  scopes: GrantedScope[];
  teamId: string | null;
}): void {
  const usable = scopesForAudience({ scopes, teamId });

  if (usable.length === scopes.length) {
    return;
  }

  const refused = scopes.filter((scope) => !usable.includes(scope));

  throw new ActionError("INPUT_PARSE_ERROR", {
    key: "Client.Settings.ApiKeys.errorTeamKeyAccountScope",
    params: { scopes: refused.join(", ") },
  });
}

// A bearer credential can only create a key with a subset of its own scopes. A cookie session
// (no principal, or `scopes: null`) can grant any scope.
function assertNoScopeEscalation(scopes: GrantedScope[]): void {
  const granted = getBearerPrincipal()?.scopes;

  if (!granted) {
    return;
  }

  if (scopes.some((scope) => !granted.includes(scope))) {
    throw new ActionError("FORBIDDEN", ESCALATION_DETAIL);
  }
}

// Only live keys count toward the limit. The check runs inside the INSERT (`LIVE_API_KEY_SQL`),
// so two parallel creates cannot both pass. D1 has no transactions.
function buildCapacityGuard({
  userId,
  teamId,
  nowSec,
}: {
  userId: string;
  teamId: string | null;
  nowSec: number;
}): { predicate: string; binds: (string | number)[] } {
  if (teamId) {
    return {
      predicate: `(SELECT COUNT(*) FROM api_key WHERE "teamId" = ? AND ${LIVE_API_KEY_SQL}) < ?`,
      binds: [teamId, nowSec, MAX_API_KEYS_PER_TEAM],
    };
  }

  return {
    predicate: `(SELECT COUNT(*) FROM api_key WHERE "userId" = ? AND "teamId" IS NULL AND ${LIVE_API_KEY_SQL}) < ?`,
    binds: [userId, nowSec, MAX_API_KEYS_PER_USER],
  };
}

// Every caller sends the expiry in days, so time zones do not matter.
export function apiKeyExpiryFromDays(days?: number | null): Date | null {
  return days ? new Date(Date.now() + days * DAY_IN_MS) : null;
}

/** `createApiKey` from the validated request, shared by the settings action and the REST route. */
export function createApiKeyFromInput(input: CreateApiKeySchema) {
  return createApiKey({
    teamId: input.teamId ?? null,
    name: input.name,
    scopes: input.scopes,
    expiresAt: apiKeyExpiryFromDays(input.expiresInDays),
  });
}

/** Creates keys from the public scope catalog only. Used by settings, REST, and MCP. */
export function createApiKey(params: CreateApiKeyParams): Promise<CreatedApiKey> {
  return issueApiKey({ ...params, isAllowedScope: isApiScope, keyPrefix: API_KEY_PREFIX_LIVE });
}

// Checks access itself, so settings, REST, MCP, and the admin panel all use the same rules. Only
// the scope catalog differs by caller.
export async function issueApiKey({
  teamId = null,
  name,
  scopes,
  expiresAt = null,
  isAllowedScope,
  keyPrefix,
}: IssueApiKeyParams): Promise<CreatedApiKey> {
  const session = await requireVerifiedEmail();
  const validScopes = assertValidScopes({ scopes, isAllowedScope });

  // Account-level: a team key must not create a key for another team, or a personal key.
  assertAccountAudience();
  assertNoScopeEscalation(validScopes);
  assertScopesFitAudience({ scopes: validScopes, teamId });

  if (teamId) {
    await requireTeamPermission(teamId, TEAM_PERMISSIONS.MANAGE_API_KEYS);
  }

  const userId = session.userId;
  const db = getDB();
  const d1 = db.$client;
  const id = `akey_${createRandomId()}`;
  const nowSec = toUnixSeconds(new Date());
  // The prefix comes with the catalog, not from the request.
  const generated = await generateApiKey({ prefix: keyPrefix });
  const guard = buildCapacityGuard({ userId, teamId, nowSec });

  const result = await d1
    .prepare(
      `INSERT INTO api_key
         ("id", "createdAt", "updatedAt", "updateCounter", "userId", "teamId", "name", "keyHash",
          "keyPrefix", "last4", "scopes", "expiresAt", "revokedAt", "lastUsedAt")
       SELECT ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL
       WHERE ${guard.predicate}`,
    )
    .bind(
      id,
      nowSec,
      nowSec,
      userId,
      teamId,
      name,
      generated.hash,
      generated.prefix,
      generated.last4,
      JSON.stringify(validScopes),
      expiresAt ? toUnixSeconds(expiresAt) : null,
      ...guard.binds,
    )
    .run();

  if (!didInsert(result)) {
    throw new ActionError("PRECONDITION_FAILED", teamId
      ? { key: "Client.Settings.ApiKeys.errorTeamLimitReached", params: { max: MAX_API_KEYS_PER_TEAM } }
      : { key: "Client.Settings.ApiKeys.errorUserLimitReached", params: { max: MAX_API_KEYS_PER_USER } });
  }

  return {
    secret: generated.secret,
    key: {
      id,
      name,
      keyPrefix: generated.prefix,
      last4: generated.last4,
      scopes: validScopes,
      teamId,
      createdAt: new Date(nowSec * 1000),
      lastUsedAt: null,
      expiresAt: expiresAt ?? null,
    },
  };
}

// Only keys the owner can still use. Expired keys next to live ones looked like working keys.
async function listPersonalApiKeys(): Promise<ApiKeySummary[]> {
  const session = await requireVerifiedEmail();
  const db = getDB();

  const rows = await db.query.apiKeyTable.findMany({
    where: {
      userId: session.userId,
      teamId: { isNull: true },
      RAW: (table) => isLiveApiKey({ now: new Date(), table }),
    },
    columns: SUMMARY_COLUMNS,
    orderBy: { createdAt: "desc" },
  });

  return rows.map(toSummary);
}

/** A key whose scopes are all public. The settings scope picker can show only this type. */
export interface PublicApiKeySummary extends Omit<ApiKeySummary, "scopes"> {
  scopes: ApiScope[];
}

// Shared by the listings and the re-scope guard, so the UI never offers an edit that then fails.
// A key with both public and admin scopes counts as internal.
export function isPublicApiKey(key: ApiKeySummary): key is PublicApiKeySummary {
  return key.scopes.every(isApiScope);
}

/**
 * The owner's key list, for account settings and `GET /api/v1/api-keys`. Leave out keys with admin
 * scopes: third-party OAuth clients can hold `api-keys:read`, and must not see admin scope names.
 */
export async function listUserApiKeys(): Promise<PublicApiKeySummary[]> {
  return (await listPersonalApiKeys()).filter(isPublicApiKey);
}

/** The complement, for the admin panel. Gated by `listAdminApiKeys`, which proves admin first. */
export async function listOwnInternalApiKeys(): Promise<ApiKeySummary[]> {
  return (await listPersonalApiKeys()).filter((key) => !isPublicApiKey(key));
}

/**
 * Team keys cannot hold admin scopes. The filter makes that explicit, and gives the team settings
 * picker the type it needs.
 */
export async function listTeamApiKeys({
  teamId,
}: {
  teamId: string;
}): Promise<PublicApiKeySummary[]> {
  await requireTeamPermission(teamId, TEAM_PERMISSIONS.MANAGE_API_KEYS);
  const db = getDB();

  const rows = await db.query.apiKeyTable.findMany({
    where: {
      teamId,
      RAW: (table) => isLiveApiKey({ now: new Date(), table }),
    },
    columns: SUMMARY_COLUMNS,
    orderBy: { createdAt: "desc" },
  });

  return rows.map(toSummary).filter(isPublicApiKey);
}

// The page to revalidate for a key, or null for a personal key. It checks no access, so call it
// only next to an authorized read or write of the same key.
export async function getApiKeyTeamSlug({ keyId }: { keyId: string }): Promise<string | null> {
  const db = getDB();

  const row = await db.query.apiKeyTable.findFirst({
    where: { id: keyId },
    columns: { teamId: true },
    with: { team: { columns: { slug: true } } },
  });

  return row?.team?.slug ?? null;
}

// Changing scopes follows the same rules as creating a key: account audience, no escalation, and
// the team permission for a team key.
export async function updateApiKeyScopes({
  keyId,
  scopes,
}: {
  keyId: string;
  scopes: string[];
}): Promise<ApiKeySummary> {
  const session = await requireVerifiedEmail();
  const validScopes = assertValidScopes({ scopes, isAllowedScope: isApiScope });

  assertAccountAudience();
  assertNoScopeEscalation(validScopes);

  const db = getDB();
  const key = await db.query.apiKeyTable.findFirst({
    where: { id: keyId },
    columns: { ...SUMMARY_COLUMNS, userId: true, keyHash: true },
  });

  // Same error for "not yours", "does not exist", and "revoked", so key ids cannot be guessed.
  if (!key || key.revokedAt || (!key.teamId && key.userId !== session.userId)) {
    throw new ActionError("NOT_FOUND", { key: "Client.Settings.ApiKeys.errorKeyNotFound" });
  }

  assertScopesFitAudience({ scopes: validScopes, teamId: key.teamId });

  // No UI offers this, but a caller with the key id can get here. This path sets only public
  // scopes, so it would remove the admin scopes of an internal key.
  if (!isPublicApiKey(toSummary(key))) {
    throw new ActionError("FORBIDDEN", { key: "Client.Settings.ApiKeys.errorKeyNotEditable" });
  }

  if (key.teamId) {
    await requireTeamPermission(key.teamId, TEAM_PERMISSIONS.MANAGE_API_KEYS);
  }

  await db.update(apiKeyTable).set({ scopes: validScopes }).where(eq(apiKeyTable.id, keyId));

  // The KV snapshot holds the scopes. Without this, a narrowed key keeps its old scopes until the TTL.
  await deleteApiKeyCache({ keyHash: key.keyHash });

  return toSummary({ ...key, scopes: validScopes });
}

/**
 * Revoke one key for its owner. Deletes the row from D1 and the snapshot from KV. No reader uses a
 * revoked row, so no tombstone is kept.
 */
export async function revokeApiKey({ keyId }: { keyId: string }): Promise<{ success: true }> {
  const session = await requireVerifiedEmail();
  const db = getDB();

  const key = await db.query.apiKeyTable.findFirst({
    where: { id: keyId },
    columns: { id: true, userId: true, teamId: true },
  });

  // Same error for "not yours", "does not exist", and "already deleted", so key ids cannot be guessed.
  if (!key || (!key.teamId && key.userId !== session.userId)) {
    throw new ActionError("NOT_FOUND", { key: "Client.Settings.ApiKeys.errorKeyNotFound" });
  }

  if (key.teamId) {
    await requireTeamPermission(key.teamId, TEAM_PERMISSIONS.MANAGE_API_KEYS);
  }

  await deleteApiKeysByIds({ ids: [key.id] });

  return { success: true };
}
