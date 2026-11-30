import "server-only";
import { cache } from "react";
import { SYSTEM_ROLES_ENUM, TEAM_PERMISSIONS } from "@/constants/team-roles";
import { getDB } from "@/db";
import { teamMembershipTable, teamTable } from "@/db/schema";
import { requireVerifiedEmail } from "@/utils/auth";
import { requireTeamPermission } from "@/utils/team-auth";
import { generateSlug } from "@/utils/slugify";
import { syncStripeCustomerTeamName } from "@/utils/team-subscription";
import { enqueueTeamSessionsRefresh } from "@/lib/scheduler/enqueue";
import { ActionError } from "@/lib/action-error";
import { isTeamInAudience } from "@/lib/api/principal";
import { eq, and, count, gt, isNull, or } from "drizzle-orm";
import { updateAllSessionsOfUser } from "@/utils/kv-session";
import { getActiveTeamMembership, isMembershipCurrentlyActive } from "@/utils/team-membership";
import { MAX_TEAMS_CREATED_PER_USER, MAX_TEAMS_JOINED_PER_USER } from "@/constants";
import {
  bothGuards,
  buildMembershipInsert,
  buildTeamInsert,
  didInsert,
  isUniqueConstraintError,
  toUnixSeconds,
  whenTeamExists,
  withinJoinedTeamCap,
  withinOwnedTeamCap,
} from "@/lib/teams/team-writes";
import { createHexId, createRandomId } from "@/utils/random-token";

// A narrow, client-safe projection of a team for the teams listing UI.
// Excludes billingEmail, Stripe customer/subscription IDs, raw settings JSON,
// subscription status/add-ons, and trial timestamps that live on the full team row.
export interface TeamSummary {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  avatarUrl: string | null;
  role: {
    id: string;
    name: string;
    isSystemRole: boolean;
  };
}

// Request-scoped cached lookup shared by team pages (generateMetadata + page render
// hit it in the same RSC pass).
export const getTeamBySlug = cache(async (teamSlug: string) => {
  const db = getDB();
  return db.query.teamTable.findFirst({ where: { slug: teamSlug } });
});

// Owned counts active owner memberships. Joined counts every active membership. For the create-team
// caps (pre-check and diagnosis). The INSERT guard enforces them (see ACTIVE_MEMBERSHIP_PREDICATE).
function isActiveMembership() {
  return and(
    eq(teamMembershipTable.isActive, 1),
    or(isNull(teamMembershipTable.expiresAt), gt(teamMembershipTable.expiresAt, new Date())),
  );
}

async function getUserTeamCounts(userId: string) {
  const db = getDB();

  const [ownedResult, joinedResult] = await Promise.all([
    db.select({ value: count() })
      .from(teamMembershipTable)
      .where(
        and(
          eq(teamMembershipTable.userId, userId),
          eq(teamMembershipTable.roleId, SYSTEM_ROLES_ENUM.OWNER),
          eq(teamMembershipTable.isSystemRole, 1),
          isActiveMembership(),
        )
      ),
    db.select({ value: count() })
      .from(teamMembershipTable)
      .where(and(eq(teamMembershipTable.userId, userId), isActiveMembership())),
  ]);

  return {
    teamsOwned: ownedResult[0]?.value ?? 0,
    teamsJoined: joinedResult[0]?.value ?? 0,
  };
}

export async function createTeam({
  name,
  description,
  avatarUrl
}: {
  name: string;
  description?: string;
  avatarUrl?: string;
}): Promise<TeamSummary> {
  // requireVerifiedEmail throws when there is no verified session, so it always returns one here.
  const session = await requireVerifiedEmail();
  const userId = session.userId;
  const db = getDB();

  // Friendly pre-checks for UX only. The atomic guard in the INSERT below is the
  // actual enforcement, so a concurrent race cannot slip past these read-then-write counts.
  const { teamsOwned, teamsJoined } = await getUserTeamCounts(userId);

  if (teamsOwned >= MAX_TEAMS_CREATED_PER_USER) {
    throw new ActionError("FORBIDDEN", {
      key: "Client.Dashboard.Teams.errorCreateLimit",
      params: { max: MAX_TEAMS_CREATED_PER_USER },
    });
  }

  // Creating a team also joins it, so it counts against the joined-team cap.
  if (teamsJoined >= MAX_TEAMS_JOINED_PER_USER) {
    throw new ActionError("FORBIDDEN", {
      key: "Client.Dashboard.Teams.errorJoinLimit",
      params: { max: MAX_TEAMS_JOINED_PER_USER },
    });
  }

  // Ids are generated up front so the two inserts link inside one atomic batch. The
  // guarded INSERTs below are the authoritative enforcement of both caps, so the
  // pre-checks above are UX-only and a concurrent race cannot slip past them.
  const teamId = `team_${createRandomId()}`;
  const membershipId = `tmem_${createRandomId()}`;
  const nowSeconds = toUnixSeconds(new Date());
  const baseSlug = generateSlug(name);
  const d1 = db.$client;

    // The team row inserts only while both caps hold, and the owner membership inserts in the same
    // batch, so a failure cannot leave a team with no owner. A concurrent create can take the slug,
    // so retry with a suffixed slug.
  let teamCreated = false;
  let slug = baseSlug;

  for (let attempt = 0; attempt < 5 && !teamCreated; attempt++) {
    slug = attempt === 0 ? baseSlug : `${baseSlug}-${createHexId(3)}`;

    try {
      const results = await d1.batch([
        buildTeamInsert(
          d1,
          { id: teamId, name, slug, description: description ?? null, avatarUrl: avatarUrl ?? null, nowSec: nowSeconds },
          bothGuards(
            withinOwnedTeamCap({ userId, max: MAX_TEAMS_CREATED_PER_USER, nowSec: nowSeconds }),
            withinJoinedTeamCap({ userId, max: MAX_TEAMS_JOINED_PER_USER, nowSec: nowSeconds }),
          ),
        ),
        buildMembershipInsert(
          d1,
          {
            id: membershipId,
            teamId,
            userId,
            roleId: SYSTEM_ROLES_ENUM.OWNER,
            isSystemRole: true,
            invitedBy: userId,
            invitedAtSec: nowSeconds,
            joinedAtSec: nowSeconds,
            nowSec: nowSeconds,
          },
          whenTeamExists(teamId),
        ),
      ]);

      // The batch committed. Either the team row inserted, or a cap guard blocked it (0 changes);
      // neither is retryable — only the slug-collision throw below retries.
      teamCreated = didInsert(results[0]);
      break;
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        continue;
      }
      throw error;
    }
  }

  if (!teamCreated) {
    // The batch wrote no team. One read disambiguates a cap block (for the right error message)
    // from repeated slug collisions across every retry.
    const { teamsOwned: owned, teamsJoined: joined } = await getUserTeamCounts(userId);

    if (joined >= MAX_TEAMS_JOINED_PER_USER) {
      throw new ActionError("FORBIDDEN", {
        key: "Client.Dashboard.Teams.errorJoinLimit",
        params: { max: MAX_TEAMS_JOINED_PER_USER },
      });
    }

    if (owned >= MAX_TEAMS_CREATED_PER_USER) {
      throw new ActionError("FORBIDDEN", {
        key: "Client.Dashboard.Teams.errorCreateLimit",
        params: { max: MAX_TEAMS_CREATED_PER_USER },
      });
    }

    throw new ActionError("ERROR", { key: "Client.Dashboard.Teams.errorSlugGeneration" });
  }

  await updateAllSessionsOfUser(userId);

  // The same summary shape every other team read returns, built from the write's own inputs: the
  // creator is always the owner, and re-reading the row would only re-read what was just written.
  return {
    id: teamId,
    name,
    slug,
    description: description ?? null,
    avatarUrl: avatarUrl ?? null,
    role: { id: SYSTEM_ROLES_ENUM.OWNER, name: SYSTEM_ROLES_ENUM.OWNER, isSystemRole: true },
  };
}

function logRenameFollowUpFailure(step: string) {
  return (error: unknown) => {
    console.error(`Team rename follow-up failed: ${step}`, error);
  };
}

/** The renamed row, as every rename caller needs it. */
interface RenamedTeam {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  avatarUrl: string | null;
  stripeCustomerId: string | null;
}

// The rename without the team-permission check, for staff in the admin panel, who have no
// membership. It does not authorize, so call it only behind a check. `actingUserId` is the member
// who renames, or null for staff.
export async function applyTeamRename(
  { teamId, name, actingUserId }: { teamId: string; name: string; actingUserId: string | null },
): Promise<RenamedTeam> {
  const db = getDB();

  const [renamedTeam] = await db
    .update(teamTable)
    .set({ name })
    .where(eq(teamTable.id, teamId))
    .returning({
      id: teamTable.id,
      name: teamTable.name,
      slug: teamTable.slug,
      description: teamTable.description,
      avatarUrl: teamTable.avatarUrl,
      stripeCustomerId: teamTable.stripeCustomerId,
    });

    // On the member path, `requireTeamPermission` already refuses an unknown team, so this fires
    // only if the team was deleted meanwhile. The admin path has no such check, so it refuses here.
  if (!renamedTeam) {
    throw new ActionError("NOT_FOUND", { key: "Client.Dashboard.Teams.errorTeamNotFound" });
  }

  // D1 has no transactions, so the rename above is already durable: no follow-up may fail it.
  // Every member's cached name and the Stripe customer metadata catch up out of band.
  const followUps: Promise<unknown>[] = [
    syncStripeCustomerTeamName({ stripeCustomerId: renamedTeam.stripeCustomerId, name })
      .catch(logRenameFollowUpFailure("Stripe customer sync")),
    enqueueTeamSessionsRefresh(teamId).catch(logRenameFollowUpFailure("team sessions refresh enqueue")),
  ];

  // The acting user's own sessions refresh so their team switcher updates immediately, rather than
  // waiting for the queued refresh every other member gets.
  if (actingUserId) {
    followUps.push(
      updateAllSessionsOfUser(actingUserId).catch(logRenameFollowUpFailure("acting user sessions")),
    );
  }

  await Promise.all(followUps);

  return renamedTeam;
}

// A rename does not change `slug`: the slug is the team's URL, and regenerating it
// would break bookmarks, shared links, and invitation emails already in flight.
export async function renameTeam(
  { teamId, name }: { teamId: string; name: string },
): Promise<TeamSummary> {
  const session = await requireTeamPermission(teamId, TEAM_PERMISSIONS.EDIT_TEAM_SETTINGS);

  const renamedTeam = await applyTeamRename({ teamId, name, actingUserId: session.userId });

  // The same summary shape `createTeam` and `getUserTeams` return, so no caller has to re-read the
  // team and patch the new name over a stale listing. The membership is the request-cached one
  // `requireTeamPermission` already resolved above.
  const membership = await getActiveTeamMembership({ teamId, userId: session.userId });

  return {
    id: renamedTeam.id,
    name: renamedTeam.name,
    slug: renamedTeam.slug,
    description: renamedTeam.description,
    avatarUrl: renamedTeam.avatarUrl,
    role: {
      id: membership?.roleId ?? "",
      name: membership?.roleName ?? "",
      isSystemRole: membership?.isSystemRole ?? false,
    },
  };
}

// Membership is the read authorization for a single team: `getUserTeams` already returns exactly
// the teams the caller can open, so filtering it cannot leak a team they are not a member of.
export async function getTeamForCaller(teamId: string): Promise<TeamSummary> {
  const team = (await getUserTeams()).find((candidate) => candidate.id === teamId);

  if (!team) {
    throw new ActionError("NOT_FOUND", { key: "Client.Dashboard.Teams.errorTeamNotFoundOrNotMember" });
  }

  return team;
}

export const getUserTeams = cache(async (): Promise<TeamSummary[]> => {
  // requireVerifiedEmail throws when there is no verified session, so it always returns one here.
  const session = await requireVerifiedEmail();
  const db = getDB();

  const userTeams = await db.query.teamMembershipTable.findMany({
    where: { userId: session.userId },
    // Only load what the summary DTO exposes; never hydrate billing/Stripe/settings columns.
    // isActive/expiresAt drive the active-membership filter below.
    columns: {
      teamId: true,
      roleId: true,
      isSystemRole: true,
      isActive: true,
      expiresAt: true,
    },
    with: {
      team: {
        columns: {
          id: true,
          name: true,
          slug: true,
          description: true,
          avatarUrl: true,
        },
      },
    },
  });

    // List only teams the user can open: the page guard returns 404 for inactive or expired
    // memberships. A team API key sees only its own team, so a team credential cannot list the
    // owner's other teams.
  const activeTeams = userTeams.filter((membership) =>
    isTeamInAudience(membership.teamId) &&
    isMembershipCurrentlyActive({
      isActive: membership.isActive,
      expiresAt: membership.expiresAt,
    }),
  );

  // System role ids carry their own name; custom roles need a lookup for the display name.
  const customRoleIds = Array.from(new Set(
    activeTeams.filter((membership) => !membership.isSystemRole).map((membership) => membership.roleId),
  ));
  const customRoles = customRoleIds.length === 0
    ? []
    : await db.query.teamRoleTable.findMany({
        where: { id: { in: customRoleIds } },
        columns: { id: true, name: true, teamId: true },
      });
  // Key on (teamId, roleId) so a role only supplies a name for its own team; a membership
  // pointing at another team's roleId resolves to no name, matching resolveMembershipPermissions.
  const customRoleNameByTeamAndId = new Map(
    customRoles.map((role) => [`${role.teamId}:${role.id}`, role.name]),
  );

  // This function doesn't enforce the MAX_TEAMS_JOINED_PER_USER limit directly
  // since it's just retrieving teams, but we use the constant here to show that
  // we're aware of the limit in the system
  if (activeTeams.length > MAX_TEAMS_JOINED_PER_USER) {
    console.warn(`User ${session.userId} has exceeded the maximum teams limit: ${activeTeams.length}/${MAX_TEAMS_JOINED_PER_USER}`);
  }

  return activeTeams.map((membership) => ({
    id: membership.team.id,
    name: membership.team.name,
    slug: membership.team.slug,
    description: membership.team.description,
    avatarUrl: membership.team.avatarUrl,
    role: {
      id: membership.roleId,
      name: membership.isSystemRole
        ? membership.roleId
        : (customRoleNameByTeamAndId.get(`${membership.teamId}:${membership.roleId}`) ?? ""),
      isSystemRole: Boolean(membership.isSystemRole),
    },
  }));
});
