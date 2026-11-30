import "server-only";

import type { MiddlewareHandler } from "hono";
import { describeRoute, type DescribeRouteOptions, type ResponsesWithResolver } from "hono-openapi";

import { audienceGuard } from "@/api/middleware/audience";
import { securityForScope } from "@/api/openapi-document";
import { COMMON_ERROR_RESPONSES } from "@/api/openapi";
import { createPolicyMarker } from "@/api/operation-policy";
import { traceApiOperation } from "@/api/operation-trace";
import type { ApiEnv } from "@/api/types";
import { audienceExtension, type ApiOperationAudience } from "@/lib/api/audience";
import { requirePrincipal, requireScope } from "@/lib/api/principal";
import type { ApiScope } from "@/lib/api/scopes";

// A route states its scope and audience once. This emits the OpenAPI `security` metadata and the
// guard. The guard runs before `validator()`, so a caller without access cannot learn the schema
// from a 400. A test checks that every route in `apiApp.routes` uses it.

interface ApiOperationPolicy {
  /** Carried so the route-table audits can pin an exception by id, which no path rename breaks. */
  operationId: string;
  /**
   * Required, so a missing scope fails to compile. `null` means any credential can call it. The
   * route-table audit allows `null` only on the credential introspection route.
   */
  scope: ApiScope | null;
  audience: ApiOperationAudience;
}

const policyMarker = createPolicyMarker<ApiOperationPolicy>("__apiOperationPolicy");

type ApiOperationSpec = Omit<DescribeRouteOptions, "security" | "responses"> &
  ApiOperationPolicy & {
    /** Success responses only; the shared failure modes are documented for every operation. */
    responses: ResponsesWithResolver;
  };

function policyGuard(policy: ApiOperationPolicy): MiddlewareHandler<ApiEnv> {
  const assertAudience = audienceGuard(policy.audience);

  // Check the audience first. A team key cannot hold account-only scopes, so a scope error would
  // ask for a scope it can never get. A null-scope operation still requires a principal.
  const guard: MiddlewareHandler<ApiEnv> = (c, next) =>
    traceApiOperation({
      c,
      next,
      operation: { ...policy, surface: "public" },
      guard: () => {
        assertAudience(c);

        if (policy.scope === null) {
          requirePrincipal();
        } else {
          requireScope(policy.scope);
        }
      },
    });

  return policyMarker.carry({ guard, policy });
}

/**
 * Spread into a route registration ahead of its validators and handler:
 * `.post("/teams", ...apiOperation({ ..., scope, audience, responses }), validator(...), handler)`.
 */
export function apiOperation({
  scope,
  audience,
  responses,
  ...spec
}: ApiOperationSpec): [MiddlewareHandler<ApiEnv>, MiddlewareHandler<ApiEnv>] {
  return [
    describeRoute({
      ...spec,
      // Also in the document: the MCP tool list uses it to hide operations a team credential
      // cannot call.
      ...audienceExtension(audience),
      security: securityForScope(scope ?? undefined),
      responses: { ...COMMON_ERROR_RESPONSES, ...responses },
    }),
    policyGuard({ operationId: spec.operationId, scope, audience }),
  ];
}

/** The policy a mounted handler declares, for the route-table audits. */
export function readOperationPolicy(handler: unknown): ApiOperationPolicy | undefined {
  return policyMarker.read(handler);
}
