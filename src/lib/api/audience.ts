import type { OpenAPIV3_1 } from "openapi-types";

// Each operation declares its audience in `src/api/operation.ts`. The generated document carries
// it, so the docs and the MCP tool derivation can read it.

/** Vendor extension the generated document carries an operation's declared audience in. */
export const AUDIENCE_EXTENSION_KEY = "x-audience";

export const API_OPERATION_AUDIENCES = ["account", "team", "any"] as const;

export type ApiOperationAudience = (typeof API_OPERATION_AUDIENCES)[number];

// Treat an unreadable declaration as account-only. Otherwise a team credential can see a tool that
// only returns 403.
export const DEFAULT_OPERATION_AUDIENCE: ApiOperationAudience = "account";

function isApiOperationAudience(value: unknown): value is ApiOperationAudience {
  return API_OPERATION_AUDIENCES.includes(value as ApiOperationAudience);
}

/** Spread into a route's document metadata, the way `hiddenFromMcp()` is. */
export function audienceExtension(audience: ApiOperationAudience): Record<string, unknown> {
  return { [AUDIENCE_EXTENSION_KEY]: audience };
}

/** The audience an operation declares, or the fail-closed default when it declares none. */
export function audienceOfOperation(operation: OpenAPIV3_1.OperationObject): ApiOperationAudience {
  const declared = (operation as Record<string, unknown>)[AUDIENCE_EXTENSION_KEY];

  return isApiOperationAudience(declared) ? declared : DEFAULT_OPERATION_AUDIENCE;
}
