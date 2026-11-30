import "server-only";

import documentJson from "virtual:api-openapi-document";
import type { OpenAPIV3_1 } from "openapi-types";

import { JSON_CONTENT_TYPE } from "@/constants";
import { STATIC_API_DOCUMENT_EDGE_CACHE_CONTROL } from "@/constants/cache-control";

// The generated document for `GET /api/v1/openapi.json`, the MCP tools, and the docs UI. The build
// creates it (`scripts/generate-openapi.mjs`), because the Valibot to JSON Schema step is too slow
// for a request. Its inputs are all static, so the result is the same.

/** The document as served: answering with these bytes costs no serialization. */
const apiDocumentJson: string = documentJson;

/** Shared by the Worker's edge fast path and the Hono route, so both send the same headers. */
export function apiDocumentResponse(): Response {
  return new Response(apiDocumentJson, {
    headers: {
      "cdn-cache-control": STATIC_API_DOCUMENT_EDGE_CACHE_CONTROL,
      "content-type": JSON_CONTENT_TYPE,
    },
  });
}

let parsed: OpenAPIV3_1.Document | null = null;

/** Parsed once per isolate, on first use. Most API requests never need the 60+ KiB document. */
export function apiDocument(): OpenAPIV3_1.Document {
  parsed ??= JSON.parse(apiDocumentJson) as OpenAPIV3_1.Document;

  return parsed;
}
