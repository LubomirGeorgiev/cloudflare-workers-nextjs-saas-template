// ---------------------------------------------------------------------------
// Curation layer for downstream projects.
//
// Each REST endpoint becomes an MCP tool. Use this map, keyed by `operationId`, to rename a tool,
// change its description, or hide it. To hide a tool from its route, use `...hiddenFromMcp()`.
// ---------------------------------------------------------------------------

export interface McpToolOverride {
  /** Keep the endpoint in the REST API and the docs, but never advertise it as a tool. */
  hidden?: boolean;
  /** Rename the tool; the REST operationId is unaffected. */
  name?: string;
  title?: string;
  description?: string;
}

export const MCP_TOOL_OVERRIDES: Record<string, McpToolOverride> = {};
