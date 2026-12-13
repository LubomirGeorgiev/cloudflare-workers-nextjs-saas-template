import "server-only";

import { createMcpHandler } from "agents/mcp/server";

import { adminApiApp } from "@/api/admin";
import { adminApiDocument } from "@/api/admin/generated-document";
import { ADMIN_MCP_PATH, SITE_NAME } from "@/constants";
import { ActionError } from "@/lib/action-error";
import { assertAnyAdminPrincipal } from "@/lib/admin/admin-principal";
import { isAdminOperatorScope } from "@/lib/api/admin-scopes";
import { actionErrorToProblem, toProblemResponse } from "@/lib/api/errors";
import type { ApiPrincipal } from "@/lib/api/principal";
import { buildDerivedMcpServer } from "@/mcp/derived-server";
import type { McpToolDescriptor } from "@/mcp/derive-tools";
import { requireMcpPrincipal, resolveMcpPrincipal } from "@/mcp/principal";

// The internal MCP server. It works like `./index.ts`, with the admin document and app. No public
// list or `WWW-Authenticate` challenge names it; staff find it in the admin panel. The error below
// also adds no challenge header.

const MISSING_CREDENTIAL = "The admin MCP endpoint needs an authenticated credential.";

/** Drop a tool with no scope, a public scope, or the ingest scope, which works over REST only. */
function isReachable({
  descriptor,
  principal,
}: {
  descriptor: McpToolDescriptor;
  principal: ApiPrincipal;
}): boolean {
  if (!descriptor.scope || !isAdminOperatorScope(descriptor.scope)) {
    return false;
  }

  return principal.scopes.includes(descriptor.scope);
}

/** The HTTP check below already rejects non-admins, so this only reads who the caller is. */
async function createAdminMcpServer({ requestInfo }: { requestInfo?: Request }) {
  const principal = await requireMcpPrincipal({ missingCredentialMessage: MISSING_CREDENTIAL });

  return buildDerivedMcpServer({
    name: `${SITE_NAME} admin MCP`,
    document: adminApiDocument(),
    app: adminApiApp,
    principal,
    requestInfo,
    isReachable: (descriptor) => isReachable({ descriptor, principal }),
  });
}

// Stateless Streamable HTTP, like the public server. No Origin/Host check here: the entrypoint and
// the OAuth provider already handled the request.
const adminMcpHandler = createMcpHandler(createAdminMcpServer, {
  route: ADMIN_MCP_PATH,
  allowedOriginHostnames: "*",
});

/**
 * Check access here, not in the factory. `createMcpHandler` turns a factory throw into HTTP 500,
 * so a normal auth error would look like an outage. Here it becomes a problem+json response.
 *
 * @returns the refusal response, or `null` when the caller may open a session.
 */
async function refuseUnauthorized({
  request,
  ctx,
}: {
  request: Request;
  ctx: ExecutionContext;
}): Promise<Response | null> {
  try {
    // Read the props from `ctx`: the handler's auth context does not exist until the factory runs.
    const principal = await resolveMcpPrincipal(ctx.props);

    if (!principal) {
      throw new ActionError("NOT_AUTHORIZED", MISSING_CREDENTIAL);
    }

    // Any internal scope opens a session. `isReachable` hides the tools that the credential cannot
    // call, and each route checks its own scope again.
    await assertAnyAdminPrincipal({ principal });

    return null;
  } catch (error) {
    return toProblemResponse(actionErrorToProblem({ error, request }));
  }
}

/** Mounted on the OAuth provider's `apiHandlers`, which is what authenticates the request. */
export const adminMcpApiHandler = {
  fetch: async (request: Request, workerEnv: Env, ctx: ExecutionContext): Promise<Response> => {
    const refusal = await refuseUnauthorized({ request, ctx });

    return refusal ?? (await adminMcpHandler(request, workerEnv, ctx));
  },
};
