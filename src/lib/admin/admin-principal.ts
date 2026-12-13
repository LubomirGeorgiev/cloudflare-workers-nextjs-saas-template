import "server-only";

import { ROLES_ENUM } from "@/app/enums";
import { getDB } from "@/db";
import { ActionError } from "@/lib/action-error";
import { isBanned } from "@/lib/account/ban";
import { hasScope, requirePrincipal, type ApiPrincipal } from "@/lib/api/principal";
import { ADMIN_OPERATOR_SCOPE_NAMES, isAdminOperatorScope, type AdminScope } from "@/lib/api/admin-scopes";

// Authorization for the internal admin API and MCP. The credential must have the operation's
// `admin:*` scope, and the account must be an admin now. The role comes from D1 on each request,
// so a demotion takes effect at once.

// The same text for "no admin scope" and "no longer an admin", so a non-admin cannot learn that
// internal scopes exist. A live admin gets the specific message below.
const NOT_ADMIN_DETAIL = "This credential is not authorized for administrative operations.";

function missingAdminScopeDetail(scope: AdminScope): string {
  return `This credential is missing the required scope: ${scope}.`;
}

// The entry points that admit any operator scope name the whole set, because no single scope is
// the required one there.
const MISSING_ANY_ADMIN_SCOPE_DETAIL =
  `This credential is missing a required scope: one of ${ADMIN_OPERATOR_SCOPE_NAMES.join(", ")}.`;

/**
 * Read the role from D1, not from `principal.user.role`, which comes from a KV snapshot with a TTL.
 * A demoted admin's key would keep its power until the TTL ends. Staff traffic is low.
 */
export async function isLiveAdmin(userId: string): Promise<boolean> {
  const user = await getDB().query.userTable.findFirst({
    where: { id: userId },
    columns: { role: true, bannedAt: true },
  });

  return user !== undefined && isLiveAdminUser(user);
}

/** The rule of `isLiveAdmin` for a row that a caller already read, such as one query for many users. */
export function isLiveAdminUser(user: { role: string; bannedAt: Date | null }): boolean {
  // The ban is read from the same row as the role, so it costs nothing extra. Banning an admin is
  // refused anyway (staff demote first), which makes this the repair for a direct database ban.
  return user.role === ROLES_ENUM.ADMIN && !isBanned(user);
}

/**
 * The check both guards share: audience, then live role. It reads the principal passed in, not
 * AsyncLocalStorage, because the internal MCP server checks while it builds a session, before any
 * dispatch enters that storage.
 */
async function assertLiveAdminPrincipal({
  principal,
}: {
  principal?: ApiPrincipal;
}): Promise<ApiPrincipal> {
  const caller = principal ?? requirePrincipal();

  // Admin scopes are account-only, so no team key can hold one; asserted against the principal
  // itself because this gate must not depend on another file's catalog flag staying correct.
  if (caller.audience.type !== "personal") {
    throw new ActionError("FORBIDDEN", NOT_ADMIN_DETAIL);
  }

  // Role before scope, and both refusals are the neutral sentence unless the caller is staff.
  if (!(await isLiveAdmin(caller.userId))) {
    throw new ActionError("FORBIDDEN", NOT_ADMIN_DETAIL);
  }

  return caller;
}

/**
 * Guard behind every admin operation, mounted by `adminOperation` ahead of the validators so a
 * credential that may not call an operation never learns its schema from a 400.
 */
export async function assertAdminPrincipal({
  scope,
  principal,
}: {
  scope: AdminScope;
  /** Omit inside a request, where `apiAuth` has already established the principal. */
  principal?: ApiPrincipal;
}): Promise<ApiPrincipal> {
  const caller = await assertLiveAdminPrincipal({ principal });

  if (!hasScope(caller, scope)) {
    throw new ActionError("FORBIDDEN", missingAdminScopeDetail(scope));
  }

  return caller;
}

/**
 * Guard for the entry points that admit any operator scope: the MCP session and the internal
 * document. Not `admin:read` specifically, because several operations declare `admin:write` alone,
 * so a write-only credential exists and must pass here. An ingest-only key does not pass.
 */
export async function assertAnyAdminPrincipal({
  principal,
}: {
  /** Omit inside a request, where `apiAuth` has already established the principal. */
  principal?: ApiPrincipal;
}): Promise<ApiPrincipal> {
  const caller = await assertLiveAdminPrincipal({ principal });

  if (!caller.scopes.some(isAdminOperatorScope)) {
    throw new ActionError("FORBIDDEN", MISSING_ANY_ADMIN_SCOPE_DETAIL);
  }

  return caller;
}
