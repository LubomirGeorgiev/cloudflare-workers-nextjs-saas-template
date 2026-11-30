import "server-only";

import { revalidatePath } from "next/cache";

import { ADMIN_TEAMS_PATH, ADMIN_USERS_PATH } from "@/constants";

// Which admin pages a write invalidates. Memberships and team API keys show on both the team and
// the user page, so a write to one must refresh both. This clears the admin's client router cache.

export function revalidateAdminUser(userId: string): void {
  revalidatePath(`${ADMIN_USERS_PATH}/${userId}`);
}

// The listing carries each team's member count and preview faces, so it goes stale with the page.
export function revalidateAdminTeam(teamId: string): void {
  revalidatePath(`${ADMIN_TEAMS_PATH}/${teamId}`);
  revalidatePath(ADMIN_TEAMS_PATH);
}

/** A membership or a team-scoped API key: both pages list it, either page can act on it. */
export function revalidateAdminTeamAndUser({
  teamId,
  userId,
}: {
  teamId: string | null;
  userId: string;
}): void {
  if (teamId) {
    revalidateAdminTeam(teamId);
  }

  revalidateAdminUser(userId);
}
