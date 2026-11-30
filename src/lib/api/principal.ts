import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";

import { ActionError } from "@/lib/action-error";
import type { GrantedScope } from "@/lib/api/admin-scopes";
import type { CurrentSession } from "@/types";
import type { KVSession } from "@/utils/kv-session";
import { getInitials } from "@/utils/name-initials";

// Prose, not catalog keys: these become the RFC 9457 `detail`. Name the scope so an agent can ask for it.
const NO_PRINCIPAL_DETAIL = "This request is not authenticated.";

function missingScopeDetail(scope: GrantedScope): string {
  return `This credential is missing the required scope: ${scope}.`;
}

/**
 * Who a credential can act as. A team key acts only on its team. All other credentials act for
 * the whole account. An audience only narrows the owner's permissions.
 */
type ApiAudience = { type: "personal" } | { type: "team"; teamId: string };

export const PERSONAL_AUDIENCE: ApiAudience = { type: "personal" };

interface ApiPrincipalBase {
  userId: string;
  user: KVSession["user"];
  teams: KVSession["teams"];
  /** Can include `admin:*` scopes. `assertAdminPrincipal` still checks the live admin role. */
  scopes: GrantedScope[];
  /** Required, so each credential resolver must set it. */
  audience: ApiAudience;
}

export interface ApiKeyPrincipal extends ApiPrincipalBase {
  kind: "api-key";
  keyId: string;
}

export interface OAuthGrantPrincipal extends ApiPrincipalBase {
  kind: "oauth-grant";
  clientId: string;
  /** Absent only on a token minted before the exchange callback stamped it; such a token cannot
   * be cached or rate-limited per grant, so it falls back to account-wide handling. */
  grantId?: string;
}

// No cookie-session variant: a cookie caller never enters the ALS, and the guards below treat
// "no principal" as unrestricted.
export type ApiPrincipal = ApiKeyPrincipal | OAuthGrantPrincipal;

export function toApiAudience(teamId: string | null | undefined): ApiAudience {
  return teamId ? { type: "team", teamId } : PERSONAL_AUDIENCE;
}

function isApiAudience(value: unknown): value is ApiAudience {
  if (!value || typeof value !== "object") {
    return false;
  }

  const audience = value as Record<string, unknown>;
  if (audience.type === "personal") {
    return true;
  }

  return audience.type === "team" && typeof audience.teamId === "string" && !!audience.teamId;
}

// The provider hands props back as `unknown` — an OAuth grant's have been through KV and JSON, so
// nothing but this check stands between a malformed blob and a principal the guards will trust.
export function isApiPrincipal(value: unknown): value is ApiPrincipal {
  if (!value || typeof value !== "object") {
    return false;
  }

  const candidate = value as Record<string, unknown>;

  if (typeof candidate.userId !== "string" || !candidate.userId) {
    return false;
  }
  if (!candidate.user || typeof candidate.user !== "object") {
    return false;
  }
  if (!Array.isArray(candidate.teams) || !Array.isArray(candidate.scopes)) {
    return false;
  }
  if (!isApiAudience(candidate.audience)) {
    return false;
  }

  if (candidate.kind === "api-key") {
    return typeof candidate.keyId === "string" && !!candidate.keyId;
  }
  if (candidate.kind === "oauth-grant") {
    return typeof candidate.clientId === "string" && !!candidate.clientId;
  }

  return false;
}

const principalStorage = new AsyncLocalStorage<ApiPrincipal>();

export function runWithPrincipal<T>(principal: ApiPrincipal, fn: () => T): T {
  return principalStorage.run(principal, fn);
}

export function getBearerPrincipal(): ApiPrincipal | undefined {
  return principalStorage.getStore();
}

export function hasScope(principal: ApiPrincipal, scope: GrantedScope): boolean {
  return principal.scopes.includes(scope);
}

// Callers run in the API/MCP layer, which always sets a principal. A missing one means the request
// is not authenticated.
export function requirePrincipal(): ApiPrincipal {
  const principal = getBearerPrincipal();

  if (!principal) {
    throw new ActionError("NOT_AUTHORIZED", NO_PRINCIPAL_DETAIL);
  }

  return principal;
}

export function requireScope(scope: GrantedScope): ApiPrincipal {
  const principal = requirePrincipal();

  if (!hasScope(principal, scope)) {
    throw new ActionError("FORBIDDEN", missingScopeDetail(scope));
  }

  return principal;
}

/** The team a bearer credential is confined to, or `null` for an account-wide caller. */
export function getAudienceTeamId(): string | null {
  const audience = getBearerPrincipal()?.audience;

  return audience?.type === "team" ? audience.teamId : null;
}

export function isTeamInAudience(teamId: string | undefined): boolean {
  const audienceTeamId = getAudienceTeamId();

  return audienceTeamId === null || audienceTeamId === teamId;
}

// Team operations. No principal means a cookie session, which passes. A team credential with no
// `teamId` fails.
export function assertTeamAudience(teamId: string | undefined): void {
  const audienceTeamId = getAudienceTeamId();

  if (audienceTeamId === null || audienceTeamId === teamId) {
    return;
  }

  throw new ActionError("FORBIDDEN", {
    key: "Client.Settings.ApiKeys.errorTeamKeyOtherTeam",
    params: { teamId: audienceTeamId },
  });
}

/** Account-level operations: profile, sessions, and key management. A team key fails here. */
export function assertAccountAudience(): void {
  const audienceTeamId = getAudienceTeamId();

  if (audienceTeamId === null) {
    return;
  }

  throw new ActionError("FORBIDDEN", {
    key: "Client.Settings.ApiKeys.errorTeamKeyAccountOnly",
    params: { teamId: audienceTeamId },
  });
}

// `getCurrentSession` returns this for bearer callers, so `src/lib/**` code works unchanged.
export function principalToSession(principal: ApiPrincipal): CurrentSession {
  return {
    // Bearer credentials have no KV session, so these fields are null. Expiry is on the credential.
    kind: "bearer",
    id: null,
    createdAt: null,
    expiresAt: null,
    userId: principal.userId,
    user: {
      ...principal.user,
      initials: getInitials(`${principal.user.firstName} ${principal.user.lastName}`),
    },
    teams: principal.teams,
  };
}
