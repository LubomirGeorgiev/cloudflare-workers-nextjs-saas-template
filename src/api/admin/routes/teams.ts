import "server-only";

import { Hono } from "hono";

import { ADMIN_API_TAGS } from "@/api/admin/openapi-document";
import { adminOperation } from "@/api/admin/operation";
import { apiValidator } from "@/api/middleware/problem-json";
import { jsonResponse } from "@/api/openapi";
import type { ApiEnv } from "@/api/types";
import { cancelTeamSubscriptionAsAdmin } from "@/lib/admin/team-billing-admin";
import {
  loadTeamLimitOverrides,
  setTeamLimitOverridesAsStaff,
  type TeamLimitOverridesView,
} from "@/lib/admin/team-limit-overrides";
import { removeUserFromTeam } from "@/lib/admin/user-credentials";
import { requirePrincipal } from "@/lib/api/principal";
import { applyTeamRename } from "@/lib/teams/teams";
import { successSchema } from "@/schemas/api/common.schema";
import type { v } from "@/lib/validation";
import {
  adminCancelTeamSubscriptionResultSchema,
  adminCancelTeamSubscriptionSchema,
  adminRenamedTeamSchema,
  adminRenameTeamBodySchema,
  adminSetTeamLimitOverridesBodySchema,
  adminTeamIdParamSchema,
  adminTeamMemberParamSchema,
  adminTeamLimitsSchema,
} from "@/schemas/api/admin.schema";

export const adminTeamRoutes = new Hono<ApiEnv>()
  .patch(
    "/teams/:teamId",
    ...adminOperation({
      operationId: "adminRenameTeam",
      tags: [ADMIN_API_TAGS.teams],
      summary: "Rename a team",
      description:
        "Changes a team's name, as staff, and returns the team. The slug does not change, so " +
        "the team's URLs keep working. Members see the new name after their sessions refresh. " +
        "The Stripe customer gets the new name in the background. Returns 404 for an unknown team.",
      scope: "admin:write",
      responses: {
        200: jsonResponse({ description: "The renamed team.", schema: adminRenamedTeamSchema }),
      },
    }),
    apiValidator("param", adminTeamIdParamSchema),
    apiValidator("json", adminRenameTeamBodySchema),
    async (c) => {
      // No acting member: staff rename a team that they are not in.
      const renamed = await applyTeamRename({
        teamId: c.req.valid("param").teamId,
        name: c.req.valid("json").name,
        actingUserId: null,
      });

      return c.json({ id: renamed.id, name: renamed.name, slug: renamed.slug });
    },
  )
  .delete(
    "/teams/:teamId/members/:userId",
    ...adminOperation({
      operationId: "adminRemoveTeamMember",
      tags: [ADMIN_API_TAGS.teams],
      summary: "Remove a user from a team",
      description:
        "Removes one user from a team, as staff. Pending invitations of the team to that user's " +
        "email are deleted too, so the user cannot join again with an old link. The user's " +
        "account and other teams do not change. An owner cannot be removed (403). Returns 404 " +
        "when the user is not on the team. Find a user's teams with adminGetUserCredentials.",
      scope: "admin:write",
      responses: {
        200: jsonResponse({ description: "The user was removed.", schema: successSchema }),
      },
    }),
    apiValidator("param", adminTeamMemberParamSchema),
    async (c) => c.json(await removeUserFromTeam(c.req.valid("param"))),
  )
  .delete(
    "/teams/:teamId/subscription",
    ...adminOperation({
      operationId: "adminCancelTeamSubscription",
      tags: [ADMIN_API_TAGS.teams],
      summary: "Cancel a team's subscription",
      description:
        "Cancels the team's Stripe subscription now, as staff. Effects:\n" +
        "- The team moves to the free plan at once, even if the current period is paid. No " +
        "member is removed.\n" +
        "- Nothing is refunded. Issue refunds by hand in Stripe.\n" +
        "- Usage and pending prorations that are owed are billed. Unused time is not credited.\n" +
        "- Stripe stops automatic collection of every open invoice of the customer. The debt " +
        "stays. Staff can restart collection for each invoice in Stripe.\n" +
        "- The Stripe customer, invoices, and saved cards stay, so the team can subscribe " +
        "again.\n\n" +
        "`reason` becomes the cancellation comment in Stripe. A team with no subscription " +
        "returns `cancelled: false`.",
      scope: "admin:write",
      responses: {
        200: jsonResponse({
          description: "Whether there was a subscription to cancel.",
          schema: adminCancelTeamSubscriptionResultSchema,
        }),
      },
    }),
    apiValidator("param", adminTeamIdParamSchema),
    apiValidator("json", adminCancelTeamSubscriptionSchema),
    async (c) => {
      const { teamId } = c.req.valid("param");
      const { reason } = c.req.valid("json");

      return c.json(await cancelTeamSubscriptionAsAdmin({
        teamId,
        reason: `Cancelled by staff ${requirePrincipal().userId}: ${reason}`,
      }));
    },
  )
  .get(
    "/teams/:teamId/limits",
    ...adminOperation({
      operationId: "adminGetTeamLimits",
      tags: [ADMIN_API_TAGS.teams],
      summary: "Get a team's plan limits and staff overrides",
      description:
        "Returns the plan limits of one team, in the units of the plan catalog:\n"
        + "- `planLimits`: the plan limits with add-ons. The Free limits when `isActive` is "
        + "false.\n"
        + "- `overrides`: the keys that staff set, as stored.\n"
        + "- `appliedOverrides`: the overrides in effect now.\n"
        + "- `limits`: the limits the team gets.\n"
        + "- `isActive`: false when a paid plan has no paid access, for example after a failed "
        + "payment. Then only overrides below the Free values apply. The others apply again "
        + "when the payment succeeds.\n"
        + "- `hideFromCustomer`: true when the customer dashboard does not show that the "
        + "limits are custom. The limits apply in both cases.",
      scope: "admin:read",
      responses: {
        200: jsonResponse({ description: "The team's limits.", schema: adminTeamLimitsSchema }),
      },
    }),
    apiValidator("param", adminTeamIdParamSchema),
    async (c) => c.json(toAdminTeamLimitsDto(await loadTeamLimitOverrides({ teamId: c.req.valid("param").teamId }))),
  )
  .put(
    "/teams/:teamId/limit-overrides",
    ...adminOperation({
      operationId: "adminSetTeamLimitOverrides",
      tags: [ADMIN_API_TAGS.teams],
      summary: "Set or remove a team's plan limit overrides",
      description:
        "Replaces the staff limit overrides of one team, for a custom deal. Returns the limits "
        + "in the same shape as `adminGetTeamLimits`.\n"
        + "- `overrides` is the full new set. A missing key goes back to the plan value. `{}` "
        + "removes all overrides.\n"
        + "- An override replaces the plan value, including add-ons. It is not added to it.\n"
        + "- Overrides stay when a paying team changes plan. After a failed payment, only keys "
        + "below the Free values apply until the payment succeeds. When the subscription ends, "
        + "keys at or above the Free values are deleted.\n"
        + "- Each key has a minimum and a maximum. A value outside them fails.\n"
        + "- A lower limit deletes no data. The team cannot add more until it is under the "
        + "limit.\n"
        + "- `hideFromCustomer: true` hides the \"Custom limits\" card on the customer billing "
        + "page. The limits do not change. It defaults to false, and is saved only with at least "
        + "one override.\n"
        + "- `reason` is required and goes to the audit log.",
      scope: "admin:write",
      responses: {
        200: jsonResponse({ description: "The team's limits with the new overrides.", schema: adminTeamLimitsSchema }),
      },
    }),
    apiValidator("param", adminTeamIdParamSchema),
    apiValidator("json", adminSetTeamLimitOverridesBodySchema),
    async (c) => {
      const { overrides, hideFromCustomer, reason } = c.req.valid("json");
      const view = await setTeamLimitOverridesAsStaff({
        teamId: c.req.valid("param").teamId,
        overrides,
        hideFromCustomer,
        reason,
        staffUserId: requirePrincipal().userId,
      });

      return c.json(toAdminTeamLimitsDto(view));
    },
  );

function toAdminTeamLimitsDto(view: TeamLimitOverridesView): v.InferOutput<typeof adminTeamLimitsSchema> {
  return {
    planId: view.planId,
    isActive: view.isActive,
    planLimits: view.planLimits,
    overrides: view.overrides,
    appliedOverrides: view.appliedOverrides,
    hideFromCustomer: view.hideFromCustomer,
    limits: view.limits,
  };
}
