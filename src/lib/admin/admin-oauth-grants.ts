import "server-only";

import { isAdminScope } from "@/lib/api/admin-scopes";
import {
  GRANT_REVOKE_BATCH_SIZE,
  listConnectedApps,
  listConnectedAppsForUser,
  revokeConnectedAppForUser,
  type ConnectedApp,
} from "@/lib/oauth/connected-apps";
import { requireAdmin, requireVerifiedEmail } from "@/utils/auth";
import { mapInBatches } from "@/utils/map-in-batches";

// Internal OAuth grants, in their own module: the OAuth provider imports `cloudflare:workers`, and
// the build-time OpenAPI generator evaluates `users.ts` outside workerd. `setUserRole` loads this
// file with a dynamic import for that reason.

/**
 * The caller's own OAuth grants with an internal scope, like the key list. To see another user's
 * grants, open the user from the Users page.
 */
export async function listAdminOAuthGrants(): Promise<ConnectedApp[]> {
  await requireAdmin();

  const apps = await listConnectedApps();

  return apps.filter((app) => app.scopes.some(isAdminScope));
}

/**
 * Revoking kills the grant and every token minted from it. `revokeConnectedAppForUser` scopes the
 * delete to the user id, so a grant belonging to anyone else is a no-op rather than an error.
 */
export async function revokeAdminOAuthGrant({ grantId }: { grantId: string }): Promise<void> {
  await requireAdmin();
  const session = await requireVerifiedEmail();

  await revokeConnectedAppForUser({ grantId, userId: session.userId });
}

/**
 * Revoke every OAuth grant of a user with an internal scope, when `setUserRole` demotes them.
 * Otherwise the user still sees `admin:*` in settings, and a later promotion restores the grant
 * without new consent. No authorization here: `setUserRole` checks admin first.
 */
export async function revokeInternalOAuthGrantsForUser(userId: string): Promise<number> {
  const apps = await listConnectedAppsForUser({ userId });
  const internal = apps.filter((app) => app.scopes.some(isAdminScope));

  await mapInBatches({
    items: internal,
    batchSize: GRANT_REVOKE_BATCH_SIZE,
    fn: (app) => revokeConnectedAppForUser({ grantId: app.grantId, userId }),
  });

  return internal.length;
}
