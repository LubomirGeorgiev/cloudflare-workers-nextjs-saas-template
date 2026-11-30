import "server-only";

import { Hono } from "hono";

import { apiValidator, teamIdParam } from "@/api/middleware/problem-json";
import { apiOperation } from "@/api/operation";
import { API_TAGS } from "@/api/openapi-document";
import { jsonResponse } from "@/api/openapi";
import type { ApiEnv } from "@/api/types";
import { createTeam, getTeamForCaller, getUserTeams, renameTeam, type TeamSummary } from "@/lib/teams/teams";
import type { v } from "@/lib/validation";

import { teamListSchema, teamSchema, updateTeamSchema } from "@/schemas/api/teams.schema";
import { createTeamSchema } from "@/schemas/team.schema";

export const teamRoutes = new Hono<ApiEnv>()
  .get(
    "/teams",
    ...apiOperation({
      operationId: "listTeams",
      tags: [API_TAGS.teams],
      summary: "List the caller's teams",
      description:
        "Lists the teams where the account is an active member, with its role in each team. " +
        "Inactive and expired memberships are left out. A team API key lists only its own team.",
      scope: "teams:read",
      audience: "any",
      responses: {
        200: jsonResponse({ description: "The caller's teams.", schema: teamListSchema }),
      },
    }),
    async (c) => {
      return c.json((await getUserTeams()).map(toTeamDto));
    },
  )
  .post(
    "/teams",
    ...apiOperation({
      operationId: "createTeam",
      tags: [API_TAGS.teams],
      summary: "Create a team",
      description:
        "Creates a team. The account becomes its owner and first member. The slug comes from the " +
        "name. Returns the team. Returns 403 when the account is at its team limit. " +
        "A team API key cannot call this account-level operation (403).",
      scope: "teams:write",
      audience: "account",
      responses: {
        201: jsonResponse({ description: "The created team.", schema: teamSchema }),
      },
    }),
    apiValidator("json", createTeamSchema),
    async (c) => {
      return c.json(toTeamDto(await createTeam(c.req.valid("json"))), 201);
    },
  )
  .get(
    "/teams/:teamId",
    ...apiOperation({
      operationId: "getTeam",
      tags: [API_TAGS.teams],
      summary: "Get a team",
      description:
        "Returns one team that the account belongs to. A team where the account is not an " +
        "active member returns 404.",
      scope: "teams:read",
      audience: "team",
      responses: {
        200: jsonResponse({ description: "The team.", schema: teamSchema }),
      },
    }),
    teamIdParam(),
    async (c) => {
      return c.json(toTeamDto(await getTeamForCaller(c.req.valid("param").teamId)));
    },
  )
  .patch(
    "/teams/:teamId",
    ...apiOperation({
      operationId: "updateTeam",
      tags: [API_TAGS.teams],
      summary: "Rename a team",
      description:
        "Changes a team's display name and returns the team. Requires the `edit_team_settings` " +
        "permission on that team. The slug does not change.",
      scope: "teams:write",
      audience: "team",
      responses: {
        200: jsonResponse({ description: "The renamed team.", schema: teamSchema }),
      },
    }),
    teamIdParam(),
    apiValidator("json", updateTeamSchema),
    async (c) => {
      const { teamId } = c.req.valid("param");
      const { name } = c.req.valid("json");

      return c.json(toTeamDto(await renameTeam({ teamId, name })));
    },
  );

// Pick each field, so a new TeamSummary field does not leak into the public contract.
function toTeamDto(team: TeamSummary): v.InferOutput<typeof teamSchema> {
  return {
    id: team.id,
    name: team.name,
    slug: team.slug,
    description: team.description,
    avatarUrl: team.avatarUrl,
    role: { id: team.role.id, name: team.role.name },
  };
}
