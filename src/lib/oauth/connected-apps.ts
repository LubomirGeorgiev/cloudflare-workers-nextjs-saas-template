import "server-only";

import { MAX_OAUTH_GRANTS_PER_USER } from "@/constants";

import { ActionError } from "@/lib/action-error";
import { deleteOAuthAppRow, getOAuthAppByClientId, getOAuthAppsByClientIds } from "@/lib/oauth/oauth-apps";
import { getOAuthHelpers } from "@/lib/oauth/provider-api";
import { requireVerifiedEmail } from "@/utils/auth";
import { deleteOAuthGrantCache } from "@/utils/kv-oauth-grant";

export interface ConnectedApp {
  grantId: string;
  clientId: string;
  name: string | null;
  logoUri: string | null;
  isVerified: boolean;
  scopes: string[];
  grantedAt: number | null;
}

// A user with more grants than this has something pathological going on; the cap keeps one page
// render from turning into an unbounded KV scan.
const MAX_GRANT_PAGES = 5;
const GRANT_PAGE_SIZE = 100;

// One revocation is a provider write plus a KV cache delete, so every revoke path shares this width
// to stay inside the Worker subrequest budget.
export const GRANT_REVOKE_BATCH_SIZE = 5;

interface GrantConsentMetadata {
  createdAt?: unknown;
  clientNameAtConsent?: unknown;
}

export async function listConnectedApps(): Promise<ConnectedApp[]> {
  const session = await requireVerifiedEmail();

  return listConnectedAppsForUser({ userId: session.userId });
}

// Read the app identity from D1, not `lookupClient()`: a DCR client's KV record expires after 90
// days, but its grants stay, and this page must not show "Unknown app". The last fallback is the
// name at consent. This function does not authorize, so call it only behind a check.
export async function listConnectedAppsForUser({ userId }: { userId: string }): Promise<ConnectedApp[]> {
  const helpers = getOAuthHelpers();

  const grants = [];
  let cursor: string | undefined;

  for (let page = 0; page < MAX_GRANT_PAGES; page++) {
    const result = await helpers.listUserGrants(userId, {
      cursor,
      limit: GRANT_PAGE_SIZE,
    });
    grants.push(...result.items);
    cursor = result.cursor;
    if (!cursor) {
      break;
    }
  }

  const apps = await getOAuthAppsByClientIds([...new Set(grants.map((grant) => grant.clientId))]);

  return grants.map((grant) => {
    const app = apps.get(grant.clientId);
    const metadata = (grant.metadata ?? {}) as GrantConsentMetadata;
    const consentName = typeof metadata.clientNameAtConsent === "string"
      ? metadata.clientNameAtConsent
      : null;

    return {
      grantId: grant.id,
      clientId: grant.clientId,
      name: app?.name ?? consentName,
      logoUri: app?.logoUri ?? null,
      isVerified: Boolean(app?.verifiedAt),
      scopes: grant.scope,
      grantedAt: typeof metadata.createdAt === "number"
        ? metadata.createdAt
        : grant.createdAt * 1000,
    };
  }).sort((a, b) => (b.grantedAt ?? 0) - (a.grantedAt ?? 0));
}

export async function revokeConnectedApp({ grantId }: { grantId: string }): Promise<void> {
  const session = await requireVerifiedEmail();

  await revokeConnectedAppForUser({ grantId, userId: session.userId });
}

// The provider deletes the grant, its access tokens, and its refresh token. This takes effect at
// once in the writing data center, and within about 60 s elsewhere. It does not authorize, and
// `revokeGrant` limits the delete to `userId`.
export async function revokeConnectedAppForUser({
  grantId,
  userId,
}: {
  grantId: string;
  userId: string;
}): Promise<void> {
  await getOAuthHelpers().revokeGrant(grantId, userId);
  await deleteOAuthGrantCache({ grantId });
}

/** What one new consent costs the account: this client's own grants, and the overflow it evicts. */
interface GrantCapSelection {
  replaced: ConnectedApp[];
  evicted: ConnectedApp[];
}

/**
 * Splits the account's grants into the ones this consent replaces and the ones it disconnects. The
 * consent warning and the approval use this one function, so they name the same apps. The client's
 * own grants are replaced, so they do not count against the cap.
 */
export function selectGrantCapEvictions({
  apps,
  clientId,
}: {
  apps: ConnectedApp[];
  clientId: string;
}): GrantCapSelection {
  const replaced = apps.filter((app) => app.clientId === clientId);
  const others = apps
    .filter((app) => app.clientId !== clientId)
    .sort((a, b) => (a.grantedAt ?? 0) - (b.grantedAt ?? 0));
  // One slot has to be free for the grant about to be created, hence the -1.
  const overflow = others.length - (MAX_OAUTH_GRANTS_PER_USER - 1);

  // Sorted here rather than trusted from the caller, so the oldest goes out whatever order it came
  // in. `evicted` stays oldest first: the warning lists them in the order they will go.
  return {
    replaced,
    evicted: overflow > 0 ? others.slice(0, overflow) : [],
  };
}

// `deleteClient` cascades to every grant and token of the client, across all users. The D1 row goes
// after, so a failed cascade leaves the app listed and the delete can run again.
export async function deleteOAuthApp(clientId: string): Promise<void> {
  if (!await getOAuthAppByClientId(clientId)) {
    throw new ActionError("NOT_FOUND", "OAuth app not found");
  }

  await getOAuthHelpers().deleteClient(clientId);
  await deleteOAuthAppRow(clientId);
}
