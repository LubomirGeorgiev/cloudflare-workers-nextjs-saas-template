import "server-only";

import type { MiddlewareHandler } from "hono";
import { describeRoute, type DescribeRouteOptions, type ResponsesWithResolver } from "hono-openapi";

import { securityForAdminScope } from "@/api/admin/openapi-document";
import { COMMON_ERROR_RESPONSES } from "@/api/openapi";
import { createPolicyMarker } from "@/api/operation-policy";
import { traceApiOperation } from "@/api/operation-trace";
import type { ApiEnv } from "@/api/types";
import { assertAdminPrincipal } from "@/lib/admin/admin-principal";
import type { AdminScope } from "@/lib/api/admin-scopes";

// The admin version of `src/api/operation.ts`. It emits the document metadata and the scope guard
// from one declaration. A separate helper, so the types stop an admin scope on a public route. No
// `audience` or `x-mcp` option: all admin operations are account-level and all go to the admin MCP.

interface AdminOperationPolicy {
  operationId: string;
  /** Required and non-nullable: there is no such thing as an unscoped internal operation. */
  scope: AdminScope;
}

// A separate marker, so the public reader cannot read an internal policy.
const adminPolicyMarker = createPolicyMarker<AdminOperationPolicy>("__adminOperationPolicy");

type AdminOperationSpec = Omit<DescribeRouteOptions, "security" | "responses"> &
  AdminOperationPolicy & {
    /** Success responses only; the shared failure modes are documented for every operation. */
    responses: ResponsesWithResolver;
  };

function adminPolicyGuard(policy: AdminOperationPolicy): MiddlewareHandler<ApiEnv> {
  // Every internal operation is account-level, so the span records that audience.
  const guard: MiddlewareHandler<ApiEnv> = (c, next) =>
    traceApiOperation({
      c,
      next,
      operation: { ...policy, surface: "admin", audience: "account" },
      guard: () => assertAdminPrincipal({ scope: policy.scope }),
    });

  return adminPolicyMarker.carry({ guard, policy });
}

/**
 * Spread into an internal route registration ahead of its validators and handler, exactly as
 * `apiOperation` is: `.get("/users", ...adminOperation({ ... }), validator(...), handler)`.
 */
export function adminOperation({
  scope,
  responses,
  ...spec
}: AdminOperationSpec): [MiddlewareHandler<ApiEnv>, MiddlewareHandler<ApiEnv>] {
  return [
    describeRoute({
      ...spec,
      security: securityForAdminScope(scope),
      responses: { ...COMMON_ERROR_RESPONSES, ...responses },
    }),
    adminPolicyGuard({ operationId: spec.operationId, scope }),
  ];
}

/** The policy a mounted internal handler declares, for the route-table audits. */
export function readAdminOperationPolicy(handler: unknown): AdminOperationPolicy | undefined {
  return adminPolicyMarker.read(handler);
}
