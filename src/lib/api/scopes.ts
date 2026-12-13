interface ApiScopeDefinition {
  /** Human-readable grant shown on the OAuth consent screen and in the API docs. */
  description: string;
  /**
   * True when every operation of this scope has `audience: "account"`. A team key cannot use it,
   * so a team key never gets it. `tests/integration/api-route-policy.test.ts` checks each flag.
   */
  accountOnly: boolean;
}

// Resource-level grants for API keys, OAuth consent, and the OpenAPI security schemes. A scope
// only narrows the owner's permissions. TEAM_PERMISSIONS does the fine-grained checks.
export const API_SCOPES = {
  "profile:read": {
    description: "Read your account profile, sessions, and preferences.",
    accountOnly: true,
  },
  "profile:write": {
    description: "Update your account profile and revoke your sessions.",
    accountOnly: true,
  },
  "teams:read": {
    description: "List the teams you belong to, read their details, and list the invitations sent to you.",
    accountOnly: false,
  },
  "teams:write": {
    description: "Create teams, change team details, and accept the invitations sent to you.",
    accountOnly: false,
  },
  "members:read": {
    description: "List the members of your teams.",
    accountOnly: false,
  },
  "members:write": {
    description: "Change and remove members of your teams.",
    accountOnly: false,
  },
  "invites:write": {
    description: "Send and revoke invitations to your teams.",
    accountOnly: false,
  },
  "billing:read": {
    description: "Read the subscription and billing status of your teams.",
    accountOnly: false,
  },
  "api-keys:read": {
    description: "List the API keys on your account and when they were last used.",
    accountOnly: true,
  },
  "api-keys:write": {
    description: "Create and revoke API keys on your account.",
    accountOnly: true,
  },
} as const satisfies Record<string, ApiScopeDefinition>;

export type ApiScope = keyof typeof API_SCOPES;

export const API_SCOPE_NAMES = Object.keys(API_SCOPES) as ApiScope[];

export function isApiScope(value: string): value is ApiScope {
  return Object.hasOwn(API_SCOPES, value);
}

// Do not re-export the `admin:*` catalog from `./admin-scopes.ts` here. Client components import
// this module, so its contents ship in public JavaScript.

export function describeApiScope(scope: ApiScope): string {
  return API_SCOPES[scope].description;
}

const SCOPE_SEPARATOR = ":";

/** The `resource` of `resource:action`; a scope without a separator is its own resource. */
export function apiScopeResource(scope: string): string {
  const separator = scope.lastIndexOf(SCOPE_SEPARATOR);

  return separator === -1 ? scope : scope.slice(0, separator);
}

/** The `action` of `resource:action`; a scope without a separator is its own action. */
export function apiScopeAction(scope: string): string {
  const separator = scope.lastIndexOf(SCOPE_SEPARATOR);

  return separator === -1 ? scope : scope.slice(separator + 1);
}

/** Sort in catalog order. Unknown names sort last, alphabetically. */
export function compareByCatalogOrder(a: string, b: string): number {
  const indexA = isApiScope(a) ? API_SCOPE_NAMES.indexOf(a) : API_SCOPE_NAMES.length;
  const indexB = isApiScope(b) ? API_SCOPE_NAMES.indexOf(b) : API_SCOPE_NAMES.length;

  return indexA === indexB ? a.localeCompare(b) : indexA - indexB;
}

/**
 * True for a scope that only account operations use. A name outside the public catalog returns
 * true: admin scopes are account-only, and an unknown name grants nothing.
 */
export function isAccountOnlyScope(scope: string): boolean {
  return isApiScope(scope) ? API_SCOPES[scope].accountOnly : true;
}

/** What a team key may hold, in catalog order; the whole catalog for a personal one. */
export const TEAM_KEY_SCOPES: ApiScope[] = API_SCOPE_NAMES.filter(
  (scope) => !isAccountOnlyScope(scope),
);

/**
 * The scopes a credential with this audience can hold. The principal resolver also filters
 * through here, because older team keys can still store account-only scopes.
 */
export function scopesForAudience<Scope extends string>({
  scopes,
  teamId,
}: {
  scopes: Scope[];
  teamId: string | null;
}): Scope[] {
  return teamId ? scopes.filter((scope) => !isAccountOnlyScope(scope)) : scopes;
}

// Unverified clients cannot create or list API keys. Both help an attacker.
const DCR_DENIED_SCOPES: ApiScope[] = ["api-keys:read", "api-keys:write"];

// The scope limit for unverified clients, which includes every open DCR registration. This limits
// phishing. Verify the app in /admin/oauth-apps to remove the limit.
export const DCR_ALLOWED_SCOPES: ApiScope[] = API_SCOPE_NAMES.filter(
  (scope) => !DCR_DENIED_SCOPES.includes(scope),
);

// Our consent handler calls this before completeAuthorization, so the client request cannot widen it.
export function clampScopesForClient({
  requestedScopes,
  isVerified,
}: {
  requestedScopes: string[];
  isVerified: boolean;
}): ApiScope[] {
  const allowed = isVerified ? API_SCOPE_NAMES : DCR_ALLOWED_SCOPES;

  return requestedScopes.filter((scope): scope is ApiScope =>
    isApiScope(scope) && allowed.includes(scope),
  );
}

/**
 * True when the set holds the exclusive scope together with any other scope. The key dialog and
 * `mixesIngestScope` in ./admin-scopes.ts share this one rule.
 */
export function mixesExclusiveScope({
  scopes,
  exclusiveScope,
}: {
  scopes: readonly string[];
  exclusiveScope: string;
}): boolean {
  return scopes.includes(exclusiveScope) && scopes.some((scope) => scope !== exclusiveScope);
}
