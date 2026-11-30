import "server-only";

import type { Context } from "hono";

import type { ApiEnv } from "@/api/types";
import type { ApiOperationAudience } from "@/lib/api/audience";
import { assertAccountAudience, assertTeamAudience } from "@/lib/api/principal";

// Who may call an operation, given the credential's own audience. Declared per operation next to
// its scope (see `src/api/operation.ts`), which composes this into the one guard a route mounts.
// The vocabulary itself lives in `@/lib/api/audience`, which the document readers share.

/** Team-scoped routes address their team through this path parameter. */
const TEAM_ID_PARAM = "teamId";

// `account`: a team API key gets 403. `team`: the operation acts on one team. Checking here runs
// before body validation. `any`: both can call it, and the service layer filters the results.
export function audienceGuard(
  audience: ApiOperationAudience,
): (c: Context<ApiEnv>) => void {
  if (audience === "account") {
    return () => assertAccountAudience();
  }
  if (audience === "team") {
    return (c) => assertTeamAudience(c.req.param(TEAM_ID_PARAM));
  }

  return () => {};
}
