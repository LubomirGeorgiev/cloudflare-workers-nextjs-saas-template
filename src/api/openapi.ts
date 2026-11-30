import "server-only";

import { resolver, type ResponsesWithResolver } from "hono-openapi";

import {
  buildApiInfo,
  buildApiSecuritySchemes,
  buildApiServers,
  buildApiTags,
} from "@/api/openapi-document";
import { PROBLEM_BY_CODE, PROBLEM_JSON_CONTENT_TYPE, type ProblemCode } from "@/lib/api/errors";
import { problemSchema } from "@/schemas/api/common.schema";

type SchemaInput = Parameters<typeof resolver>[0];

// Valibot pipes with no JSON Schema form (transforms, custom actions) must become a looser schema.
// If they throw, the document fails to build.
const VALIBOT_SCHEMA_OPTIONS = { errorMode: "ignore" } as const;

export function jsonResponse({
  description,
  schema,
}: {
  description: string;
  schema: SchemaInput;
}) {
  return {
    description,
    content: { "application/json": { schema: resolver(schema, VALIBOT_SCHEMA_OPTIONS) } },
  };
}

function problemResponse(description: string) {
  return {
    description,
    content: {
      [PROBLEM_JSON_CONTENT_TYPE]: { schema: resolver(problemSchema, VALIBOT_SCHEMA_OPTIONS) },
    },
  };
}

/** For an operation that refuses on the resource's current state; not in the common set. */
export function preconditionFailedResponse(description: string): ResponsesWithResolver {
  return { [PROBLEM_BY_CODE.PRECONDITION_FAILED.status]: problemResponse(description) };
}

/** For an operation that refuses because the resource changed after the caller read it. */
export function conflictResponse(description: string): ResponsesWithResolver {
  return { [PROBLEM_BY_CODE.CONFLICT.status]: problemResponse(description) };
}

// Added to every authenticated operation, so agents can read the possible errors. Keyed by problem
// code, so the status numbers come from the catalog. These texts describe a status, not one error.
const COMMON_ERROR_DESCRIPTIONS = {
  INPUT_PARSE_ERROR: "The request body, query, or path failed validation.",
  NOT_AUTHORIZED: "The credential is missing, malformed, expired, or revoked.",
  FORBIDDEN: "The credential does not have the required scope, or the caller does not have the team permission.",
  NOT_FOUND: "The resource does not exist, or this credential cannot see it.",
  RATE_LIMITED:
    "Rate limit exceeded. Retry after the number of seconds in `retry-after`. The `RateLimit-*` headers describe the limit that was hit.",
} as const satisfies Partial<Record<ProblemCode, string>>;

export const COMMON_ERROR_RESPONSES: ResponsesWithResolver = Object.fromEntries(
  Object.entries(COMMON_ERROR_DESCRIPTIONS).map(([code, description]) => [
    PROBLEM_BY_CODE[code as ProblemCode].status,
    problemResponse(description),
  ]),
);

// The generator config. Only `scripts/generate-openapi.mjs` loads it, by path, at build time.
// oxlint-disable project/no-unused-module-exports -- Imported by the build-time generator.
// fallow-ignore-next-line unused-export -- Loaded by path from scripts/generate-openapi.mjs.
export function openApiGeneratorOptions() {
  return {
    documentation: {
      openapi: "3.1.0",
      info: buildApiInfo(),
      servers: buildApiServers(),
      tags: buildApiTags(),
      components: { securitySchemes: buildApiSecuritySchemes() },
    },
  };
}
// oxlint-enable project/no-unused-module-exports
