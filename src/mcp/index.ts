import "server-only";

import { createMcpHandler } from "agents/mcp/server";
import type { McpServer } from "@modelcontextprotocol/server";

import { apiApp } from "@/api";
import { apiDocument } from "@/api/generated-document";
import { MCP_PATH, SITE_NAME } from "@/constants";
import { hasScope, type ApiPrincipal } from "@/lib/api/principal";
import { isApiScope } from "@/lib/api/scopes";
import { buildDerivedMcpServer } from "@/mcp/derived-server";
import { mcpToolNameByOperationId, type McpToolDescriptor } from "@/mcp/derive-tools";
import { requireMcpPrincipal } from "@/mcp/principal";

// The remote MCP server. Its tools come from the OpenAPI document, so a new REST endpoint becomes a
// tool. The OAuth provider validates both credential types. Shared code is in `./derived-server.ts`.

const MISSING_CREDENTIAL = "The MCP endpoint needs an authenticated credential.";

// ---------------------------------------------------------------------------
// Extension seam for downstream projects.
//
// Register tools that have no REST endpoint here. Check the principal's scopes yourself.
// ---------------------------------------------------------------------------
// oxlint-disable project/no-unused-module-exports -- Template extension point.
// fallow-ignore-next-line unused-export -- Intentionally empty until a fork registers its own tools.
export function registerCustomTools(__params: { server: McpServer; principal: ApiPrincipal }): void {}
// oxlint-enable project/no-unused-module-exports

// A credential sees only the tools it can call. An operation with an unknown scope is hidden.
function isReachable({
  descriptor,
  principal,
}: {
  descriptor: McpToolDescriptor;
  principal: ApiPrincipal;
}): boolean {
  // A team credential can never call an account-level operation, so hide those tools. Keep team
  // tools: only a wrong team id fails, and that error names the right team.
  if (principal.audience.type === "team" && descriptor.audience === "account") {
    return false;
  }

  // Only credential introspection has no scope (the route-table audit checks this). Show it to
  // every credential.
  if (!descriptor.scope) {
    return true;
  }

  return isApiScope(descriptor.scope) && hasScope(principal, descriptor.scope);
}

// Machine text, so English only. Tool names come from the derived map, so renamed tools stay correct.
function serverInstructions(): string {
  const names = mcpToolNameByOperationId(apiDocument());
  const tool = (operationId: string) => names.get(operationId) ?? operationId;

  return [
    `Call ${tool("getCredential")} first. Every credential can call it. It returns the audience, ` +
      "the team `id` of a team credential, and the scopes in force.",
    "A team tool takes the team `id`, not the team slug. A personal credential can get the ids " +
      `from ${tool("listTeams")} when that tool is listed.`,
    "The tool list shows only the tools that this credential can call. A missing scope hides a " +
      "tool. A team credential sees no account tools. Some operations are not tools. " +
      "If a scope or the audience hides a tool that you need, ask the user for a different " +
      "credential.",
    "A failed call returns a stable error `code` and a `detail` that names the cause. Branch on " +
      "the code, and read the detail to decide the next step.",
  ].join("\n");
}

async function createMcpServer({ requestInfo }: { requestInfo?: Request }) {
  const principal = await requireMcpPrincipal({ missingCredentialMessage: MISSING_CREDENTIAL });

  return buildDerivedMcpServer({
    name: `${SITE_NAME} MCP`,
    document: apiDocument(),
    app: apiApp,
    principal,
    requestInfo,
    isReachable: (descriptor) => isReachable({ descriptor, principal }),
    registerExtraTools: registerCustomTools,
    instructions: serverInstructions(),
  });
}

// Stateless Streamable HTTP. The SDK still supports 2025-era clients. No Origin/Host check here:
// the entrypoint and the OAuth provider already handled the request.
const mcpHandler = createMcpHandler(createMcpServer, {
  route: MCP_PATH,
  allowedOriginHostnames: "*",
});

/** Mounted on the OAuth provider's `apiHandlers`, which is what authenticates the request. */
export const mcpApiHandler = {
  fetch: (request: Request, workerEnv: Env, ctx: ExecutionContext): Promise<Response> =>
    mcpHandler(request, workerEnv, ctx),
};
