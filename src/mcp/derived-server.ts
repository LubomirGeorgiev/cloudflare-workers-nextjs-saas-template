import "server-only";

import { env } from "cloudflare:workers";
import { fromJsonSchema, McpServer, type JsonSchemaType } from "@modelcontextprotocol/server";
import type { OpenAPIV3_1 } from "openapi-types";

import type { ApiApp } from "@/api/types";
import { API_VERSION, SITE_DOMAIN } from "@/constants";
import { runWithPrincipal, type ApiPrincipal } from "@/lib/api/principal";
import { deriveMcpTools, type McpToolDescriptor } from "@/mcp/derive-tools";
import { buildToolRequest, toToolResult } from "@/mcp/tool-request";

// Shared MCP server code: compile tool schemas, dispatch calls in-process, and register the tools a
// principal can reach. The public and admin servers pass their own document, app, and access rule.

interface McpToolRegistration {
  descriptor: McpToolDescriptor;
  /** Everything `registerTool` reads apart from the callback, which is the only per-request half. */
  config: ReturnType<typeof buildToolConfig>;
}

// `fromJsonSchema` compiles the full schema tree, which is slow. Do not run it on each request.
function buildToolConfig(descriptor: McpToolDescriptor) {
  return {
    title: descriptor.title,
    description: descriptor.description,
    annotations: descriptor.annotations,
    inputSchema: fromJsonSchema<Record<string, unknown>>(descriptor.inputSchema as JsonSchemaType),
    ...(descriptor.outputSchema
      ? { outputSchema: fromJsonSchema(descriptor.outputSchema as JsonSchemaType) }
      : {}),
  };
}

// Keyed on the document object, which is memoized per isolate. Each JSON-RPC POST builds a new
// server, so without this cache every request compiles every schema again.
const registrationsByDocument = new WeakMap<object, McpToolRegistration[]>();

function loadToolRegistrations(document: OpenAPIV3_1.Document): McpToolRegistration[] {
  const cached = registrationsByDocument.get(document);
  if (cached) {
    return cached;
  }

  const registrations = deriveMcpTools({ document }).map((descriptor) => ({
    descriptor,
    config: buildToolConfig(descriptor),
  }));

  registrationsByDocument.set(document, registrations);

  return registrations;
}

// Call the Hono app directly. A Worker cannot fetch its own URL (error 1042). The principal passes
// through AsyncLocalStorage, and the API's auth middleware reuses it.
async function dispatch({
  descriptor,
  args,
  origin,
  principal,
  app,
}: {
  descriptor: McpToolDescriptor;
  args: Record<string, unknown>;
  origin: string;
  principal: ApiPrincipal;
  app: ApiApp;
}): Promise<Response> {
  const request = buildToolRequest({ descriptor, args, origin });

  // `app.fetch` can be sync or async. Await it inside the ALS run, so the principal stays in scope.
  return runWithPrincipal(principal, () => app.fetch(request, env));
}

function registerDerivedTool({
  server,
  registration,
  origin,
  principal,
  app,
}: {
  server: McpServer;
  registration: McpToolRegistration;
  origin: string;
  principal: ApiPrincipal;
  app: ApiApp;
}): void {
  const { descriptor, config } = registration;
  const callback = async (args: Record<string, unknown>) =>
    toToolResult({
      descriptor,
      response: await dispatch({ descriptor, args: args ?? {}, origin, principal, app }),
    });

  // The SDK infers argument types from a static schema. Ours is built at runtime, so assert the type.
  (server.registerTool as (name: string, config: unknown, cb: unknown) => unknown)(
    descriptor.name,
    config,
    callback,
  );
}

/**
 * Build the server for one request: register every tool this principal can reach, then let the
 * caller add its own.
 */
export function buildDerivedMcpServer({
  name,
  document,
  app,
  principal,
  requestInfo,
  isReachable,
  registerExtraTools,
  instructions,
}: {
  name: string;
  document: OpenAPIV3_1.Document;
  app: ApiApp;
  principal: ApiPrincipal;
  requestInfo?: Request;
  /** Keeps `tools/list` honest: a credential never sees a tool whose operation it could not call. */
  isReachable: (descriptor: McpToolDescriptor) => boolean;
  registerExtraTools?: (params: { server: McpServer; principal: ApiPrincipal }) => void;
  /** Sent on `initialize`; clients show it to the model before any tool call. */
  instructions?: string;
}): McpServer {
  const server = new McpServer({ name, version: API_VERSION }, instructions ? { instructions } : undefined);
  const origin = requestInfo ? new URL(requestInfo.url).origin : `https://${SITE_DOMAIN}`;

  for (const registration of loadToolRegistrations(document)) {
    if (!isReachable(registration.descriptor)) {
      continue;
    }

    registerDerivedTool({ server, registration, origin, principal, app });
  }

  registerExtraTools?.({ server, principal });

  return server;
}
