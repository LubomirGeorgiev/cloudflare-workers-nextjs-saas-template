// Vendor extension keys in the generated document. `x-audience` is in `./audience.ts`. The document
// producer and its readers both import from here.

/** Spec extension a route sets to `false` to keep its operation out of the MCP tool surface. */
export const MCP_EXTENSION_KEY = "x-mcp";

// Spread into a route's `apiOperation` options to hide the endpoint from MCP. It stays in the REST
// API and the docs.
// oxlint-disable-next-line project/no-unused-module-exports -- Template extension point.
export function hiddenFromMcp(): Record<string, unknown> {
  return { [MCP_EXTENSION_KEY]: false };
}
