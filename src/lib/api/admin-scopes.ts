import "server-only";

import { isApiScope, mixesExclusiveScope, type ApiScope } from "@/lib/api/scopes";

// The internal scope catalog. Keep it `server-only`: client components import `./scopes.ts`, and
// a client import of this file must fail the build. `assertAdminPrincipal` also checks the live
// admin role on each request. Admin keys come from `createAdminApiKey` or from an OAuth grant.

export const ADMIN_SCOPES = {
  "admin:read": {
    description: "Read internal administrative data across every account on this deployment.",
  },
  "admin:write": {
    description:
      "Perform internal administrative operations across every account on this deployment.",
  },
  // The alert scopes are separate on purpose: `admin:read` and `admin:write` do not include them.
  "admin:alerts:read": {
    description:
      "Read the staff alerts on this deployment: the list of errors and warnings, and the unread count.",
  },
  "admin:alerts:write": {
    description:
      "Mark the staff alerts on this deployment as read. This changes only the read state of an alert.",
  },
  // A machine credential. It must be the only scope of its key, and OAuth never grants it.
  "admin:alerts:ingest": {
    description:
      "Send staff alerts and heartbeat pings from a machine over REST. A key with this scope can read nothing and holds no other scope.",
  },
} as const satisfies Record<string, { description: string }>;

export type AdminScope = keyof typeof ADMIN_SCOPES;

export const ADMIN_SCOPE_NAMES = Object.keys(ADMIN_SCOPES) as AdminScope[];

export const ADMIN_ALERTS_INGEST_SCOPE = "admin:alerts:ingest" satisfies AdminScope;

/**
 * The scopes of a staff operator, a person or an agent that reads or manages admin data. Every
 * admin scope except the ingest scope. Only these open an MCP session or come from OAuth consent.
 */
export const ADMIN_OPERATOR_SCOPE_NAMES = ADMIN_SCOPE_NAMES.filter(isAdminOperatorScope);

export function isAdminScope(value: string): value is AdminScope {
  return Object.hasOwn(ADMIN_SCOPES, value);
}

/** The one admin scope that OAuth never grants. Only an API key holds it, as its only scope. */
export function isIngestScope(value: string): value is typeof ADMIN_ALERTS_INGEST_SCOPE {
  return value === ADMIN_ALERTS_INGEST_SCOPE;
}

export function isAdminOperatorScope(value: string): value is AdminScope {
  return isAdminScope(value) && !isIngestScope(value);
}

/** The ingest scope must be the only scope of its key, so a leaked machine key can read nothing. */
export function mixesIngestScope(scopes: readonly string[]): boolean {
  return mixesExclusiveScope({ scopes, exclusiveScope: ADMIN_ALERTS_INGEST_SCOPE });
}

/** A machine key that can only send alerts and heartbeat pings. Only such a key may ping a check. */
export function isIngestOnlyScopes(scopes: readonly string[]): boolean {
  return scopes.some(isIngestScope) && !mixesIngestScope(scopes);
}

/** Anything a stored credential may legitimately carry: the public catalog plus the internal one. */
export type GrantedScope = ApiScope | AdminScope;

export function isGrantedScope(value: string): value is GrantedScope {
  return isApiScope(value) || isAdminScope(value);
}

/**
 * Filter a stored grant to known scopes. Unknown names are dropped. This is not the access check:
 * see `clampAdminScopesForConsent` and `assertAdminPrincipal`.
 */
export function toGrantedScopes(scopes: string[]): GrantedScope[] {
  return scopes.filter(isGrantedScope);
}


/**
 * Admin scopes need an admin user and a verified client. These scopes reach every account, and
 * anyone can self-register a client with a convincing name. The ingest scope is for keys only.
 */
export function clampAdminScopesForConsent({
  requestedScopes,
  isVerified,
  isAdmin,
}: {
  requestedScopes: string[];
  isVerified: boolean;
  isAdmin: boolean;
}): AdminScope[] {
  if (!isAdmin || !isVerified) {
    return [];
  }

  return requestedScopes.filter(isAdminOperatorScope);
}

/** Whether a request is asking for anything internal at all, before any clamp decides. */
export function requestedAdminScopes(requestedScopes: string[]): AdminScope[] {
  return requestedScopes.filter(isAdminScope);
}

/** Descriptions for the consent screen, which is a client component and cannot import this file. */
export function describeAdminScopes(scopes: AdminScope[]): Record<string, string> {
  return Object.fromEntries(scopes.map((scope) => [scope, ADMIN_SCOPES[scope].description]));
}
