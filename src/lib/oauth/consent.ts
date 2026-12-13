import "server-only";

import type { AuthRequest, ClientInfo } from "@cloudflare/workers-oauth-provider";

import { OAUTH_AUTHORIZE_PATH, SITE_URL } from "@/constants";
import {
  clampAdminScopesForConsent,
  describeAdminScopes,
  isAdminOperatorScope,
  isAdminScope,
  isIngestScope,
  requestedAdminScopes,
  type AdminScope,
  type GrantedScope,
} from "@/lib/api/admin-scopes";
import { clampScopesForClient, isApiScope } from "@/lib/api/scopes";
import {
  getDiscoveredOAuthAppRegistrationSource,
  isCimdClientId,
  isLoopbackHost,
} from "@/lib/oauth/client-identity";
import {
  correctLegacyCimdOAuthAppSources,
  getOAuthAppByClientId,
  upsertOAuthApp,
} from "@/lib/oauth/oauth-apps";
import { getOAuthHelpers } from "@/lib/oauth/provider-api";

interface ConsentRequest {
  authRequest: AuthRequest;
  clientInfo: ClientInfo;
  clientName: string | null;
  logoUri: string | null;
  isVerified: boolean;
  /** Scopes that will actually be granted — already clamped for unverified clients. */
  grantedScopes: GrantedScope[];
  /** Requested scopes the clamp (or an unknown name) removed; shown so consent stays honest. */
  droppedScopes: string[];
  /** The same scopes, grouped by reason, so the screen names the true reason and remedy. */
  droppedScopeGroups: DroppedScopeGroups;
  /** Copy for every internal scope this request names: the consent screen cannot read the catalog. */
  adminScopeDescriptions: Record<string, string>;
  /**
   * The internal scopes verifying this client would unlock, or null when there is nothing to offer.
   * Non-null only when an admin is looking at an unverified client that asked for them, so the
   * screen offers verification inline instead of sending them to `/admin/oauth-apps`.
   */
  adminScopesToVerify: AdminScope[] | null;
  /** Host of the callback the code would be delivered to — the strongest anti-phishing signal. */
  redirectHost: string | null;
  /** Set when the client identifies itself by a Client ID Metadata Document URL (domain-bound). */
  cimdHost: string | null;
  /** The id itself, shown for a DCR client because it has no domain to show instead. */
  clientId: string;
  /** The code lands on this device, so the app that opened the page is the one that receives it. */
  isLoopbackRedirect: boolean;
}

function urlOf(value: string | undefined): URL | null {
  if (!value) {
    return null;
  }

  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function hostOf(value: string | undefined): string | null {
  return urlOf(value)?.host ?? null;
}

// `parseAuthRequest` only reads the query string, so rebuilding the URL against SITE_URL is
// equivalent to handing it the original request — and keeps the page free of header plumbing.
function toAuthorizeRequest(authQuery: string): Request {
  return new Request(`${SITE_URL}${OAUTH_AUTHORIZE_PATH}?${authQuery}`);
}

// Resolves everything the consent screen and the approve action both need. Called twice per
// approval: the action does not trust the browser's copy of the scopes, it re-derives
// them (including the unverified-client clamp) from the re-validated authorization request.
export async function resolveConsentRequest({
  authQuery,
  isAdmin = false,
}: {
  authQuery: string;
  /**
   * Whether the signed-in user is a live admin, decided by the caller from its own session — never
   * from the authorization request, so a client cannot influence how its consent is treated.
   * Defaults to false: a caller that has not established this must not accidentally widen a grant.
   */
  isAdmin?: boolean;
}): Promise<ConsentRequest> {
  const helpers = getOAuthHelpers();
  // Throws for an unknown client or a redirect URI the client did not register.
  const authRequest = await helpers.parseAuthRequest(toAuthorizeRequest(authQuery));

  const [clientInfo, app] = await Promise.all([
    helpers.lookupClient(authRequest.clientId),
    getOAuthAppByClientId(authRequest.clientId),
  ]);

  if (!clientInfo) {
    throw new Error("Unknown OAuth client");
  }

  const redirectUrl = urlOf(authRequest.redirectUri);
  const isVerified = Boolean(app?.verifiedAt);

  const askedForAdminScopes = requestedAdminScopes(authRequest.scope);

  // Two catalogs and two clamps, kept separate. A non-admin can approve only public scopes. The
  // internal clamp adds a scope only when both of its conditions hold.
  const grantedScopes: GrantedScope[] = [
    ...clampScopesForClient({ requestedScopes: authRequest.scope, isVerified }),
    ...clampAdminScopesForConsent({
      requestedScopes: authRequest.scope,
      isVerified,
      isAdmin,
    }),
  ];

  const droppedScopes = authRequest.scope.filter(
    (scope) => !grantedScopes.includes(scope as GrantedScope),
  );

  return {
    authRequest,
    clientInfo,
    clientName: app?.name ?? clientInfo.clientName ?? null,
    logoUri: app?.logoUri ?? clientInfo.logoUri ?? null,
    isVerified,
    grantedScopes,
    droppedScopes,
    droppedScopeGroups: groupDroppedScopes({ droppedScopes, isAdmin }),
    adminScopeDescriptions: describeAdminScopes(askedForAdminScopes),
    adminScopesToVerify: selectAdminScopesToVerify({ askedForAdminScopes, isAdmin, isVerified }),
    redirectHost: hostOf(authRequest.redirectUri),
    cimdHost: isCimdClientId(authRequest.clientId) ? hostOf(authRequest.clientId) : null,
    clientId: authRequest.clientId,
    isLoopbackRedirect: isLoopbackHost(redirectUrl?.hostname ?? ""),
  };
}

// The clamps above drop a public scope only for an unverified app, and an internal scope for a
// non-admin user or an unverified app. Only a public scope fits in an API key (`createApiKey`).
export function groupDroppedScopes({
  droppedScopes,
  isAdmin,
}: {
  droppedScopes: string[];
  isAdmin: boolean;
}): DroppedScopeGroups {
  const groups: DroppedScopeGroups = {
    unverifiedPublic: [],
    unverifiedAdmin: [],
    adminOnly: [],
    apiKeyOnly: [],
    unknown: [],
  };

  for (const scope of droppedScopes) {
    if (isApiScope(scope)) {
      groups.unverifiedPublic.push(scope);
    } else if (isIngestScope(scope) && isAdmin) {
      groups.apiKeyOnly.push(scope);
    } else if (isAdminScope(scope)) {
      (isAdmin ? groups.unverifiedAdmin : groups.adminOnly).push(scope);
    } else {
      groups.unknown.push(scope);
    }
  }

  return groups;
}

// Verification unlocks only the scopes that OAuth can grant. The ingest scope stays dropped.
function selectAdminScopesToVerify({
  askedForAdminScopes,
  isAdmin,
  isVerified,
}: {
  askedForAdminScopes: AdminScope[];
  isAdmin: boolean;
  isVerified: boolean;
}): AdminScope[] | null {
  const grantable = askedForAdminScopes.filter(isAdminOperatorScope);

  return isAdmin && !isVerified && grantable.length > 0 ? grantable : null;
}

// The only write on the consent path, so rendering or denying the screen never mirrors a client.
// A CIMD identity is created in D1 only on approval. A new approval refreshes `updatedAt` for
// retention. For DCR, this also catches a registration that the mirror missed.
export async function persistApprovedOAuthApp(consent: ConsentRequest): Promise<void> {
  const registrationSource = getDiscoveredOAuthAppRegistrationSource(
    consent.authRequest.clientId,
  );

  if (registrationSource === "cimd") {
    await correctLegacyCimdOAuthAppSources([consent.authRequest.clientId]);
  }

  await upsertOAuthApp({
    clientId: consent.authRequest.clientId,
    name: consent.clientInfo.clientName,
    logoUri: consent.clientInfo.logoUri,
    redirectUris: consent.clientInfo.redirectUris,
    tokenEndpointAuthMethod: consent.clientInfo.tokenEndpointAuthMethod,
    registrationSource,
  });
}

// What the verify path needs, and no more: a CIMD client has no D1 row until someone approves it,
// so verification would have nothing to mark. An existing row is left untouched, because the
// `updatedAt` refresh above is the retention proof of an approval, and a verify click is not one.
export async function ensureOAuthAppRecord(consent: ConsentRequest): Promise<void> {
  const existing = await getOAuthAppByClientId(consent.authRequest.clientId);

  if (existing) {
    return;
  }

  await persistApprovedOAuthApp(consent);
}

// Denial is an OAuth-protocol answer, not an error page: the client is redirected back with
// `access_denied` so it can stop waiting instead of hanging on an abandoned browser tab.
export function buildDenialRedirect(authRequest: AuthRequest): string | null {
  if (!authRequest.redirectUri) {
    return null;
  }

  const url = new URL(authRequest.redirectUri);
  url.searchParams.set("error", "access_denied");
  url.searchParams.set("error_description", "The user denied the authorization request.");
  if (authRequest.state) {
    url.searchParams.set("state", authRequest.state);
  }

  return url.toString();
}

export interface DroppedScopeGroups {
  /** Public scopes that an unverified app cannot get. An API key can hold them. */
  unverifiedPublic: string[];
  /** Internal scopes that an admin can unlock only when the app is verified. */
  unverifiedAdmin: string[];
  /** Internal scopes that only an admin can grant. No API key can hold them. */
  adminOnly: string[];
  /** Internal scopes that only an admin API key can hold, never an OAuth grant. Shown to admins only. */
  apiKeyOnly: string[];
  /** Names that no scope catalog knows. */
  unknown: string[];
}
