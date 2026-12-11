import "server-only";

import { Hono } from "hono";

import { toIsoString } from "@/utils/iso-timestamp";
import { apiValidator, teamIdParam } from "@/api/middleware/problem-json";
import { apiOperation } from "@/api/operation";
import { API_TAGS } from "@/api/openapi-document";
import { conflictResponse, jsonResponse, preconditionFailedResponse } from "@/api/openapi";
import type { ApiEnv } from "@/api/types";
import { PROBLEM_BY_CODE } from "@/lib/api/errors";
import type { v } from "@/lib/validation";
import { acceptTeamInvitationById } from "@/lib/teams/team-invitation-accept";
import { getPendingInvitationsForCurrentUser, getTeamMemberManagementData } from "@/lib/teams/team-members";
import { inviteUserToTeam } from "@/lib/teams/team-invite";
import { revokeTeamInvitation } from "@/lib/teams/team-invitation-revoke";
import { listTeamRoles } from "@/lib/teams/team-roles";
import { successSchema } from "@/schemas/api/common.schema";
import {
  acceptedInvitationSchema,
  createInvitationSchema,
  invitationListSchema,
  myInvitationListSchema,
  teamRoleListSchema,
  DEFAULT_INVITATION_ROLE_ID,
  type invitationSchema,
} from "@/schemas/api/invitations.schema";
import { invitationIdSchema, revokeTeamInvitationSchema } from "@/schemas/team-membership.schema";

type MyInvitation = Awaited<ReturnType<typeof getPendingInvitationsForCurrentUser>>[number];

type PendingInvitation = Awaited<
  ReturnType<typeof getTeamMemberManagementData>
>["pendingInvitations"][number];

function toInvitationDto(
  invitation: PendingInvitation,
): v.InferOutput<typeof invitationSchema> {
  return {
    id: invitation.id,
    email: invitation.email,
    roleId: invitation.roleId,
    roleName: invitation.roleName,
    isSystemRole: invitation.isSystemRole,
    createdAt: toIsoString(invitation.createdAt),
    expiresAt: toIsoString(invitation.expiresAt),
  };
}

function toMyInvitationDto(
  invitation: MyInvitation,
): v.InferOutput<typeof myInvitationListSchema>[number] {
  return {
    id: invitation.id,
    team: { id: invitation.team.id, name: invitation.team.name, slug: invitation.team.slug },
    roleId: invitation.roleId,
    isSystemRole: invitation.isSystemRole,
    invitedBy: {
      firstName: invitation.invitedBy.firstName,
      lastName: invitation.invitedBy.lastName,
      email: invitation.invitedBy.email,
    },
    createdAt: toIsoString(invitation.createdAt),
    expiresAt: toIsoString(invitation.expiresAt),
  };
}

export const invitationRoutes = new Hono<ApiEnv>()
  .get(
    "/teams/:teamId/roles",
    ...apiOperation({
      operationId: "listTeamRoles",
      tags: [API_TAGS.invitations],
      summary: "List the roles a team can assign",
      description:
        "Lists the role ids that createTeamInvitation accepts, with the permissions of each role. " +
        "System roles (`owner`, `member`, `guest`) exist on every team: pass them with " +
        "`isSystemRole: true`. Pass a custom role of the team with `isSystemRole: false`. " +
        "`isAssignable` is false for roles that an invitation cannot give, such as `owner`. " +
        "Requires the `access_dashboard` permission.",
      scope: "members:read",
      audience: "team",
      responses: {
        200: jsonResponse({
          description: "The roles this team can assign.",
          schema: teamRoleListSchema,
        }),
      },
    }),
    teamIdParam(),
    async (c) => c.json(await listTeamRoles(c.req.valid("param").teamId)),
  )
  .get(
    "/teams/:teamId/invitations",
    ...apiOperation({
      operationId: "listTeamInvitations",
      tags: [API_TAGS.invitations],
      summary: "List pending team invitations",
      description:
        "Lists invitations that are not accepted and not expired. Callers without the " +
        "`invite_members` permission get an empty list, with no invitee emails.",
      scope: "members:read",
      audience: "team",
      responses: {
        200: jsonResponse({
          description: "The team's pending invitations.",
          schema: invitationListSchema,
        }),
      },
    }),
    teamIdParam(),
    async (c) => {
      const { pendingInvitations } = await getTeamMemberManagementData(c.req.valid("param").teamId);

      return c.json(pendingInvitations.map(toInvitationDto));
    },
  )
  .post(
    "/teams/:teamId/invitations",
    ...apiOperation({
      operationId: "createTeamInvitation",
      tags: [API_TAGS.invitations],
      summary: "Invite someone to a team",
      description:
        "Sends an invitation email for a team seat. Requires the `invite_members` permission " +
        `and a free seat for a new invitation. Inviting an address with a pending invitation ` +
        `sends that invitation again and needs no free seat. \`roleId\` is optional and defaults ` +
        `to \`${DEFAULT_INVITATION_ROLE_ID}\`. ` +
        "Call listTeamRoles for the other role ids, and pass `isSystemRole: false` with a custom " +
        `role. When all seats are taken, returns ${PROBLEM_BY_CODE.PRECONDITION_FAILED.status} ` +
        "`PRECONDITION_FAILED`, and the detail names the limit. Returns `{ success: true }` with " +
        "no invitation id. The response is the same when the address already has an account or " +
        "is already a member. Call listTeamInvitations for the id.",
      scope: "invites:write",
      audience: "team",
      responses: {
        201: jsonResponse({ description: "The invitation was sent.", schema: successSchema }),
        ...preconditionFailedResponse("Every seat on the team's plan is taken."),
      },
    }),
    teamIdParam(),
    apiValidator("json", createInvitationSchema),
    async (c) => {
      const { teamId } = c.req.valid("param");
      const input = c.req.valid("json");

      const result = await inviteUserToTeam({ teamId, ...input });

      return c.json(result, 201);
    },
  )
  .delete(
    "/teams/:teamId/invitations/:invitationId",
    ...apiOperation({
      operationId: "revokeTeamInvitation",
      tags: [API_TAGS.invitations],
      summary: "Revoke a pending invitation",
      description:
        "Deletes a pending invitation, and its link stops working. Requires the " +
        "`invite_members` permission. An accepted or unknown invitation returns 404.",
      scope: "invites:write",
      audience: "team",
      responses: {
        200: jsonResponse({ description: "The invitation was revoked.", schema: successSchema }),
      },
    }),
    apiValidator("param", revokeTeamInvitationSchema),
    async (c) => {
      const { teamId, invitationId } = c.req.valid("param");

      return c.json(await revokeTeamInvitation({ teamId, invitationId }));
    },
  )
  .get(
    "/me/invitations",
    ...apiOperation({
      operationId: "listMyInvitations",
      tags: [API_TAGS.invitations],
      summary: "List the invitations sent to you",
      description:
        "Lists the pending team invitations sent to the account's verified email address. An " +
        "accepted or expired invitation is not listed. Each one names the team, the role it " +
        "gives, and who sent it. Accept one with acceptMyInvitation. Returns 403 when the " +
        "account email is not verified. A team API key cannot call this account-level operation.",
      scope: "teams:read",
      audience: "account",
      responses: {
        200: jsonResponse({ description: "The pending invitations.", schema: myInvitationListSchema }),
      },
    }),
    async (c) => c.json((await getPendingInvitationsForCurrentUser()).map(toMyInvitationDto)),
  )
  .post(
    "/me/invitations/:invitationId/accept",
    ...apiOperation({
      operationId: "acceptMyInvitation",
      tags: [API_TAGS.invitations],
      summary: "Accept an invitation sent to you",
      description:
        "Joins the team of a pending invitation sent to the account's verified email address, " +
        "with the role that the invitation gives. Get the id from listMyInvitations. Returns the " +
        "team id and slug. Returns 404 for an unknown invitation or one sent to another address. " +
        `Returns ${PROBLEM_BY_CODE.CONFLICT.status} \`CONFLICT\` when it is already accepted or ` +
        `the account is already on the team, and ${PROBLEM_BY_CODE.PRECONDITION_FAILED.status} ` +
        "`PRECONDITION_FAILED` when it has expired. Returns 403 when the account is at its " +
        "joined-team limit or its email is not verified. A team API key cannot call this " +
        "account-level operation.",
      scope: "teams:write",
      audience: "account",
      responses: {
        200: jsonResponse({ description: "The team that the account joined.", schema: acceptedInvitationSchema }),
        // Both codes share one status, so one entry documents both.
        ...conflictResponse(
          "`CONFLICT`: the invitation is already accepted, or the account is already on the team. "
          + "`PRECONDITION_FAILED`: the invitation has expired.",
        ),
      },
    }),
    apiValidator("param", invitationIdSchema),
    async (c) => {
      const { teamId, teamSlug } = await acceptTeamInvitationById(c.req.valid("param").invitationId);

      return c.json({ teamId, teamSlug } satisfies v.InferOutput<typeof acceptedInvitationSchema>);
    },
  );
