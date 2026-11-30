import "server-only";

import { getMcpAuthContext } from "agents/mcp/server";

import type { ApiPrincipal } from "@/lib/api/principal";
import { principalFromBearerProps } from "@/lib/oauth/bearer-props";

// Both MCP servers use this to turn a bearer credential into a principal. It is a separate module
// because the two servers must not import each other.

/**
 * Pass `props` at the HTTP boundary, where `getMcpAuthContext()` is still empty. Inside a server
 * factory, omit it.
 */
export async function resolveMcpPrincipal(props?: unknown): Promise<ApiPrincipal | null> {
  return await principalFromBearerProps(props ?? getMcpAuthContext()?.props);
}

/** The same resolution for a caller that treats a missing credential as impossible. */
export async function requireMcpPrincipal({
  missingCredentialMessage,
  props,
}: {
  missingCredentialMessage: string;
  props?: unknown;
}): Promise<ApiPrincipal> {
  const principal = await resolveMcpPrincipal(props);

  if (!principal) {
    throw new Error(missingCredentialMessage);
  }

  return principal;
}
