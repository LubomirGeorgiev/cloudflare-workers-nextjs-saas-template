import "server-only";

import { Hono } from "hono";

import { jsonResponse } from "@/api/openapi";
import { API_TAGS } from "@/api/openapi-document";
import { apiOperation } from "@/api/operation";
import type { ApiEnv } from "@/api/types";
import { requirePrincipal, type ApiPrincipal } from "@/lib/api/principal";
import type { v } from "@/lib/validation";
import { credentialSchema } from "@/schemas/api/credential.schema";

// Read from the principal's audience, so the id stays after the owner loses the membership. Return
// only the id: name and slug need `teams:read`, and this route needs no scope.
function toTeamDto(principal: ApiPrincipal): v.InferOutput<typeof credentialSchema>["team"] {
  const { audience } = principal;

  return audience.type === "team" ? { id: audience.teamId } : null;
}

// Typed against the documented schema, so a field mismatch fails to compile.
function toCredentialDto(principal: ApiPrincipal): v.InferOutput<typeof credentialSchema> {
  return {
    kind: principal.kind,
    audience: principal.audience.type,
    team: toTeamDto(principal),
    scopes: principal.scopes,
  };
}

export const credentialRoutes = new Hono<ApiEnv>().get(
  "/credential",
  ...apiOperation({
    operationId: "getCredential",
    tags: [API_TAGS.account],
    summary: "Describe the calling credential",
    description:
      "Describes the credential that makes this request. Needs no scope. Returns `kind` (how " +
      "the credential was issued), `audience` (`personal` or `team`), `team` (`{ id }` for a " +
      "team credential, or null), and `scopes` (the scopes in force, which can be fewer than " +
      "the issued scopes). Call this first when a request fails. For the team name and slug, " +
      "call getTeam with `team.id`. For the " +
      "account profile, call getMe (a team API key cannot call it).",
    // The only `scope: null` in the API (the route-table audit checks this). A caller that does
    // not know its scopes must still be able to call it.
    scope: null,
    audience: "any",
    responses: {
      200: jsonResponse({ description: "The calling credential.", schema: credentialSchema }),
    },
  }),
  (c) => c.json(toCredentialDto(requirePrincipal())),
);
