import "server-only";

import documentJson from "virtual:admin-openapi-document";
import type { OpenAPIV3_1 } from "openapi-types";

import { JSON_CONTENT_TYPE } from "@/constants";
import { INTERNAL_API_DOCUMENT_CACHE_CONTROL } from "@/constants/cache-control";

// The internal document, built by `scripts/generate-openapi.mjs`. Only an admin session or admin
// bearer credential can read it (`src/api/admin/openapi-endpoint.ts`), so it is sent as `no-store`.

/** The one response for the document, so no caller can drift on status, headers, or caching.
 * Answering with the built bytes costs no serialization. */
export function adminApiDocumentResponse(): Response {
  return new Response(documentJson, {
    headers: {
      "cache-control": INTERNAL_API_DOCUMENT_CACHE_CONTROL,
      "content-type": JSON_CONTENT_TYPE,
    },
  });
}

let parsed: OpenAPIV3_1.Document | null = null;

/** Lazy and memoized per isolate: a request that never reads the document pays nothing for it. */
export function adminApiDocument(): OpenAPIV3_1.Document {
  parsed ??= JSON.parse(documentJson) as OpenAPIV3_1.Document;

  return parsed;
}
