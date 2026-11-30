import "server-only";
import { TEAM_PERMISSIONS } from "@/constants/team-roles";
import { getDB } from "@/db";
import { teamInvitationTable } from "@/db/schema";
import { ActionError } from "@/lib/action-error";
import { eq, and, isNull } from "drizzle-orm";
import { requireTeamPermission } from "@/utils/team-auth";

// Revoke needs INVITE_MEMBERS, the same permission as create, so anyone who can invite can revoke.
export async function revokeTeamInvitation({
  teamId,
  invitationId,
}: {
  teamId: string;
  invitationId: string;
}) {
  await requireTeamPermission(teamId, TEAM_PERMISSIONS.INVITE_MEMBERS);

  const db = getDB();
  const revokedInvitations = await db.delete(teamInvitationTable)
    .where(and(
      eq(teamInvitationTable.id, invitationId),
      eq(teamInvitationTable.teamId, teamId),
      isNull(teamInvitationTable.acceptedAt),
    ))
    .returning({ id: teamInvitationTable.id });

  if (revokedInvitations.length === 0) {
    throw new ActionError("NOT_FOUND", {
      key: "Client.Dashboard.Teams.errorInvitationNotFound",
    });
  }

  return { success: true } as const;
}
