import "server-only";
import { requireVerifiedEmail } from "./auth";
import { ActionError } from "@/lib/action-error";
import { assertTeamAudience, isTeamInAudience } from "@/lib/api/principal";
import { getActiveTeamMembership } from "./team-membership";

// Decide team access from D1, not from the KV session, so a revoked membership stops at once.
// These functions also check the audience of a team API key: it can act only on its own team.
// `has*` returns false for another team. Only `require*` throws.

// This function doesn't throw exceptions, making it easier to use in pages
export const hasTeamMembership = async (teamId: string) => {
  if (!isTeamInAudience(teamId)) {
    return { hasAccess: false };
  }

  const session = await requireVerifiedEmail({ doNotThrowError: true });

  if (!session) {
    return { hasAccess: false };
  }

  const membership = await getActiveTeamMembership({ teamId, userId: session.userId });
  const isMember = !!membership;

  return {
    hasAccess: isMember,
    session: isMember ? session : undefined,
  };
};

// A probe, not a gate: an out-of-audience team reads as "no permission" rather than throwing, the
// same soft handling as hasTeamMembership. The `require*` twin below is where the audience throws.
export const hasTeamPermission = async (teamId: string, permission: string) => {
  if (!isTeamInAudience(teamId)) {
    return false;
  }

  const session = await requireVerifiedEmail();

  if (!session) {
    return false;
  }

  const membership = await getActiveTeamMembership({ teamId, userId: session.userId });

  if (!membership) {
    return false;
  }

  return membership.permissions.includes(permission);
};

// Require team permission (throws if doesn't have permission). The single audience assert for the
// service layer: the probe below it is soft, so a foreign team is refused here with its own error.
export const requireTeamPermission = async (teamId: string, permission: string) => {
  assertTeamAudience(teamId);
  const session = await requireVerifiedEmail();

  if (!session) {
    throw new ActionError("NOT_AUTHORIZED", { key: "Client.Errors.notAuthenticated" });
  }

  // A caller outside the team gets the same 404 as for a team that does not exist, so team ids
  // cannot be probed, and a wrong id (a slug) is not read as a missing role permission.
  const membership = await getActiveTeamMembership({ teamId, userId: session.userId });

  if (!membership) {
    throw new ActionError("NOT_FOUND", { key: "Client.Dashboard.Teams.errorTeamNotFoundOrNotMember" });
  }

  // Check the row read above: outside an App Router request, React `cache` does not dedupe a second read.
  if (!membership.permissions.includes(permission)) {
    throw new ActionError("FORBIDDEN", { key: "Client.Dashboard.Teams.errorTeamPermissionRequired" });
  }

  return session;
};
