import { SYSTEM_ROLES_ENUM } from "@/constants/team-roles";
import { v } from "@/lib/validation";
import { isoDateSchema } from "@/schemas/api/common.schema";
import { API_ID_EXAMPLES } from "@/schemas/fields";
import { inviteUserSchema } from "@/schemas/team-membership.schema";

const invitationBody = v.omit(inviteUserSchema, ["teamId"]);

// The role an omitted `roleId` resolves to: the least-privileged role every team has, so a
// caller who only wants to add someone never has to discover an id first.
export const DEFAULT_INVITATION_ROLE_ID: string = SYSTEM_ROLES_ENUM.MEMBER;

// `teamId` comes from the path; the body carries only what identifies the invitee and role.
// `roleId` reuses the shared field rule but becomes optional here — the dashboard always sends
// one, while an agent inviting over the API has no way to guess a value without listTeamRoles.
export const createInvitationSchema = v.object({
  ...invitationBody.entries,
  roleId: v.optional(invitationBody.entries.roleId, DEFAULT_INVITATION_ROLE_ID),
});

export const invitationSchema = v.object({
  id: v.pipe(v.string(), v.examples([API_ID_EXAMPLES.invitation])),
  email: v.string(),
  roleId: v.string(),
  roleName: v.nullable(v.string()),
  isSystemRole: v.boolean(),
  createdAt: isoDateSchema,
  expiresAt: isoDateSchema,
});

export const invitationListSchema = v.array(invitationSchema);

// An invitation sent to the caller. It names the team and the inviter, not the invitee email.
const myInvitationSchema = v.object({
  id: v.pipe(v.string(), v.examples([API_ID_EXAMPLES.invitation])),
  team: v.object({
    id: v.pipe(v.string(), v.examples([API_ID_EXAMPLES.team])),
    name: v.string(),
    slug: v.string(),
  }),
  roleId: v.string(),
  isSystemRole: v.boolean(),
  invitedBy: v.object({
    firstName: v.nullable(v.string()),
    lastName: v.nullable(v.string()),
    email: v.nullable(v.string()),
  }),
  createdAt: isoDateSchema,
  expiresAt: isoDateSchema,
});

export const myInvitationListSchema = v.array(myInvitationSchema);

export const acceptedInvitationSchema = v.object({
  teamId: v.pipe(v.string(), v.examples([API_ID_EXAMPLES.team])),
  teamSlug: v.string(),
});

const teamRoleSchema = v.object({
  // Pass this back as `roleId` to createTeamInvitation, with the matching `isSystemRole`.
  roleId: v.string(),
  // Custom roles carry a user-defined name; system roles report null and are labelled from the id.
  name: v.nullable(v.string()),
  isSystemRole: v.boolean(),
  isAssignable: v.boolean(),
  permissions: v.array(v.string()),
});

export const teamRoleListSchema = v.array(teamRoleSchema);
