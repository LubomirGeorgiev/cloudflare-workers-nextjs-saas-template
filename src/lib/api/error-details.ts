import type { ActionErrorMessageKey, ActionErrorMessageParams } from "@/lib/action-error";

// A keyed ActionError carries a catalog key, not prose. Without a row here, `detail` falls back to
// the generic sentence for its status code. Each row says what blocked the call and how to clear it.
type ProblemDetailFactory = string | ((params: ActionErrorMessageParams) => string);

// Keyed by the catalog paths that the throw sites use, so a misspelled key fails to compile.
export const PROBLEM_DETAIL_BY_MESSAGE_KEY: Partial<
  Record<ActionErrorMessageKey, ProblemDetailFactory>
> = {
  // Teams: membership, limits, and lifecycle.
  "Client.Errors.notAuthenticated": "This request is not authenticated.",
  "Client.Errors.notAuthorized": "This credential is not allowed to act on this resource.",
  "Client.Errors.emailVerificationRequired":
    "The account for this credential has not verified its email address. Verify it, then try again.",
  "Client.Dashboard.Teams.errorTeamNotFound": "No team exists with that id.",
  "Client.Dashboard.Teams.errorTeamNotFoundOrNotMember":
    "No team with that id is visible to this credential. Pass the team `id` from listTeams " +
    "(it starts with `team_`), not the team slug.",
  "Client.Dashboard.Teams.errorTeamPermissionRequired":
    "Your role in this team does not have the permission this operation needs.",
  "Client.Dashboard.Teams.errorCreateLimit": ({ max }) =>
    `You have reached the limit of ${max} teams you can create.`,
  "Client.Dashboard.Teams.errorJoinLimit": ({ max }) =>
    `You have reached the limit of ${max} teams you can belong to.`,
  "Client.Dashboard.Teams.errorSlugGeneration":
    "Could not create a unique slug from that team name. Try a different name.",

  // Invitations: the seat cap and the role argument are the two things a caller gets wrong.
  "Client.Dashboard.Teams.seatLimitReached": ({ seats }) =>
    `All ${seats} seat${seats === 1 ? "" : "s"} on this team's plan are taken by members or ` +
    "pending invitations. To invite someone, remove a member, revoke a pending invitation, or " +
    "upgrade the plan.",
  // No plan has more seats, so this row points to the seat add-on.
  "Client.Dashboard.Teams.seatLimitReachedExtraSeats": ({ seats }) =>
    `All ${seats} seat${seats === 1 ? "" : "s"} on this team are taken by members or pending ` +
    "invitations, and no plan has more seats. To invite someone, remove a member, revoke a " +
    "pending invitation, buy extra seats on the team's billing page, or contact support.",
  // A staff override does not change with the plan, so these two rows do not suggest an upgrade.
  "Client.Dashboard.Teams.seatLimitReachedCustom": ({ seats }) =>
    `This team has a custom limit of ${seats} seat${seats === 1 ? "" : "s"}, and all are taken ` +
    "by members or pending invitations. A plan upgrade does not change it. To invite someone, " +
    "remove a member, revoke a pending invitation, or contact support.",
  // The customer cannot see the override, so this row does not name it.
  "Client.Dashboard.Teams.seatLimitReachedContact": ({ seats }) =>
    `All ${seats} seat${seats === 1 ? "" : "s"} on this team are taken by members or pending ` +
    "invitations. To invite someone, remove a member, revoke a pending invitation, or contact " +
    "support.",
  "Client.Dashboard.Teams.errorInvalidRole":
    "No system role has that id. Call listTeamRoles for the role ids this team accepts. For a " +
    "custom role, pass `isSystemRole: false`.",
  "Client.Dashboard.Teams.errorRoleNotFound":
    "This team has no custom role with that id. Call listTeamRoles for the ids it accepts.",
  "Client.Dashboard.Teams.errorOwnerViaInvite":
    "You cannot invite someone as owner. A team has exactly one owner.",
  "Client.Dashboard.Teams.errorNoPermissionAssignRole":
    "To assign a role other than the default, you need the `assign_roles` or " +
    "`change_member_roles` permission.",
  "Client.Dashboard.Teams.errorCannotAssignPermissions":
    "You cannot assign a role that has permissions you do not have yourself.",
  "Client.Dashboard.Teams.errorInvitationNotFound":
    "No pending invitation has that id. It may already be accepted or revoked.",
  "Client.Dashboard.Teams.errorInvitationExpired": "That invitation has expired.",
  "Client.Dashboard.Teams.errorInvitationAlreadyAccepted":
    "That invitation has already been accepted.",
  "Client.Dashboard.Teams.errorInvitationWrongEmail":
    "That invitation is for a different email address.",
  "Client.Dashboard.Teams.errorAlreadyOnTeam": "That user is already a member of this team.",

  // Members.
  "Client.Dashboard.Teams.errorMembershipNotFound": "That user is not a member of this team.",
  "Client.Dashboard.Teams.errorCannotRemoveOwner":
    "You cannot remove the team owner. Transfer ownership first.",

  "Client.Dashboard.Teams.errorInvitationEmailNotAllowed":
    "This email address is blocked and cannot join a team. Invite a different address, or ask " +
    "an administrator to remove the block.",

  // Account lifecycle: suspension and the registration blocklist.
  "Client.Auth.SignIn.errorAccountSuspended":
    "This account is suspended. Contact support to restore access.",
  "Client.Auth.SignUp.errorEmailNotAllowed":
    "This email address is blocked and cannot create an account. Use a different address, or " +
    "ask an administrator to remove the block.",

  // Account and credentials.
  "Client.Settings.ApiKeys.errorKeyNotFound": "No API key exists with that id on this account.",
  // Do not name the scope that locks the key. Public API callers must not learn of the admin scopes.
  "Client.Settings.ApiKeys.errorKeyNotEditable":
    "You cannot change this key's scopes with this operation.",
  "Client.Settings.ApiKeys.errorInvalidScope":
    "One or more requested scopes are not in this API's scope catalog.",
  "Client.Settings.ApiKeys.errorScopesRequired": "An API key needs at least one scope.",
  "Client.Settings.ApiKeys.errorUserLimitReached": ({ max }) =>
    `This account has reached the limit of ${max} active personal API keys. Revoke a key you no ` +
    "longer use, then try again. Revoked and expired keys do not count.",
  "Client.Settings.ApiKeys.errorTeamLimitReached": ({ max }) =>
    `This team has reached the limit of ${max} active API keys. Revoke a key it no longer uses, ` +
    "then try again. Revoked and expired keys do not count.",
  "Client.Settings.ApiKeys.errorTeamKeyOtherTeam": ({ teamId }) =>
    `This API key can only act on team ${teamId}. Use a key created for the team you want, or a ` +
    "personal key.",
  "Client.Settings.ApiKeys.errorTeamKeyAccountScope": ({ scopes }) =>
    `A team API key cannot have account-only scopes (${scopes}). Remove those scopes, or leave ` +
    "out `teamId` to create a personal key.",
  "Client.Settings.ApiKeys.errorTeamKeyAccountOnly": ({ teamId }) =>
    `This API key belongs to team ${teamId} and cannot call account-level operations, such as ` +
    "the account profile, sign-in sessions, team creation, or API key management. Use a " +
    "personal API key (one created without a team).",
  "Client.Settings.Profile.errorUpdateFailed": "Could not save the profile. Try again.",

  // Billing.
  "Client.Dashboard.Billing.errorTrialUnavailable": "This team cannot start a trial on that plan.",
  "Client.Dashboard.Billing.errorStartCheckout": "Could not start a checkout session. Try again.",
};

export function resolveKeyedProblemDetail({
  messageKey,
  messageParams,
}: {
  messageKey: ActionErrorMessageKey;
  messageParams?: ActionErrorMessageParams;
}): string | undefined {
  const detail = PROBLEM_DETAIL_BY_MESSAGE_KEY[messageKey];

  if (typeof detail === "function") {
    return detail(messageParams ?? {});
  }

  return detail;
}
