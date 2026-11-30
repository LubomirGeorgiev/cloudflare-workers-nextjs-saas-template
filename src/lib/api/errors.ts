import "server-only";

import { API_ERRORS_DOCS_PATH, SITE_URL } from "@/constants";
import { ActionError } from "@/lib/action-error";
import { resolveKeyedProblemDetail } from "@/lib/api/error-details";
import type { ProblemFieldError } from "@/lib/api/field-errors";
import { rateLimitHeaders } from "@/lib/api/rate-limit-headers";
import { RateLimitError, type RateLimitSnapshot } from "@/utils/with-rate-limit";

export const PROBLEM_JSON_CONTENT_TYPE = "application/problem+json";

// Clients branch on `code`, so nothing here is translated. The i18n catalogs are for the UI.
const FALLBACK_CODE = "INTERNAL_SERVER_ERROR";
const FALLBACK_STATUS = 500;
const FALLBACK_DETAIL = "An unexpected error occurred.";
const PROBLEM_TYPE_BASE = `${SITE_URL}${API_ERRORS_DOCS_PATH}`;

// The tables below and the `/docs/api/errors` page derive from this list. A new code without a
// status, title, and detail row fails to compile.
export const PROBLEM_CODES = [
  "INPUT_PARSE_ERROR",
  "BAD_REQUEST",
  "NOT_AUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "PRECONDITION_FAILED",
  "PAYLOAD_TOO_LARGE",
  "RATE_LIMITED",
  "INTERNAL_SERVER_ERROR",
] as const;

export type ProblemCode = (typeof PROBLEM_CODES)[number];

interface ProblemDefinition {
  status: number;
  title: string;
  /** RFC 9457 wants `detail` human-readable, and MCP shows it to agents as is. */
  detail: string;
}

// The `/docs/api/errors` page, the OpenAPI error responses, and the runtime mapper all read this.
export const PROBLEM_BY_CODE: Record<ProblemCode, ProblemDefinition> = {
  INPUT_PARSE_ERROR: {
    status: 400,
    title: "Invalid request",
    detail: "The request failed validation.",
  },
  BAD_REQUEST: {
    status: 400,
    title: "Invalid request",
    detail: "The request is not valid in this context.",
  },
  NOT_AUTHORIZED: {
    status: 401,
    title: "Authentication required",
    detail: "A valid bearer credential is required.",
  },
  FORBIDDEN: {
    status: 403,
    title: "Forbidden",
    detail: "This credential is not allowed to perform this operation.",
  },
  NOT_FOUND: {
    status: 404,
    title: "Not found",
    detail: "The requested resource was not found.",
  },
  CONFLICT: {
    status: 409,
    title: "Conflict",
    detail: "The request conflicts with the current state of the resource.",
  },
  PRECONDITION_FAILED: {
    status: 409,
    title: "Precondition failed",
    detail: "A precondition for this operation was not met.",
  },
  PAYLOAD_TOO_LARGE: {
    status: 413,
    title: "Payload too large",
    detail: "The request body is larger than this API accepts.",
  },
  RATE_LIMITED: {
    status: 429,
    title: "Too many requests",
    detail: "Rate limit exceeded.",
  },
  INTERNAL_SERVER_ERROR: {
    status: FALLBACK_STATUS,
    title: "Internal server error",
    detail: FALLBACK_DETAIL,
  },
};

// An ActionError `code` is a free string. An unknown code maps to the 500 row.
function problemForCode(code: string): ProblemDefinition {
  return (PROBLEM_CODES as readonly string[]).includes(code)
    ? PROBLEM_BY_CODE[code as ProblemCode]
    : PROBLEM_BY_CODE[FALLBACK_CODE];
}

/** RFC 9457 problem details; `code`, `requestId`, `retryAfter`, `errors` are our extensions. */
export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  code: string;
  detail: string;
  requestId?: string;
  retryAfter?: number;
  errors?: ProblemFieldError[];
}

export interface ProblemResult {
  status: number;
  headers: Record<string, string>;
  body: ProblemDetails;
}

interface ActionErrorToProblemParams {
  error: unknown;
  request?: Request;
}

function buildProblem({
  code,
  detail,
  status,
  requestId,
  retryAfterSeconds,
  quota,
}: {
  code: string;
  detail: string;
  status: number;
  requestId?: string;
  retryAfterSeconds?: number;
  quota?: RateLimitSnapshot;
}): ProblemResult {
  const headers: Record<string, string> = { "content-type": PROBLEM_JSON_CONTENT_TYPE };

  if (retryAfterSeconds !== undefined) {
    headers["retry-after"] = String(retryAfterSeconds);
  }

  if (quota) {
    Object.assign(headers, rateLimitHeaders(quota));
  }

  return {
    status,
    headers,
    body: {
      type: `${PROBLEM_TYPE_BASE}#${code}`,
      title: problemForCode(code).title,
      status,
      code,
      detail,
      ...(requestId ? { requestId } : {}),
      ...(retryAfterSeconds === undefined ? {} : { retryAfter: retryAfterSeconds }),
    },
  };
}

export function actionErrorToProblem({ error, request }: ActionErrorToProblemParams): ProblemResult {
  const requestId = request?.headers.get("cf-ray") ?? undefined;

  if (error instanceof RateLimitError) {
    return buildProblem({
      code: "RATE_LIMITED",
      detail: PROBLEM_BY_CODE.RATE_LIMITED.detail,
      status: PROBLEM_BY_CODE.RATE_LIMITED.status,
      requestId,
      retryAfterSeconds: error.retryAfterSeconds,
      quota: error.quota,
    });
  }

  if (error instanceof ActionError) {
    return buildProblem({
      code: error.code,
      // Inline messages are prose and pass through. A catalog key must not reach `detail`, so a
      // keyed error uses its row in error-details.ts, or the per-code sentence.
      detail: error.messageKey
        ? resolveKeyedProblemDetail({
            messageKey: error.messageKey,
            messageParams: error.messageParams,
          }) ?? problemForCode(error.code).detail
        : error.message,
      status: problemForCode(error.code).status,
      requestId,
    });
  }

  console.error("Unhandled API error:", error);

  return buildProblem({
    code: FALLBACK_CODE,
    detail: FALLBACK_DETAIL,
    status: FALLBACK_STATUS,
    requestId,
  });
}

export function toProblemResponse(problem: ProblemResult): Response {
  return new Response(JSON.stringify(problem.body), {
    status: problem.status,
    headers: problem.headers,
  });
}

const MISSING_BEARER_DETAIL =
  "This request carries no credential. Send an API key or an OAuth access token in the " +
  "`Authorization: Bearer` header.";
const REJECTED_BEARER_DETAIL =
  "The bearer credential is invalid, expired, or revoked. Create a new API key, or connect the " +
  "OAuth client again.";

/**
 * The OAuth provider rejects a bad or missing bearer token with an OAuth body or no body. Convert
 * that 401 to a problem document. Keep its headers: clients need `WWW-Authenticate` to start OAuth.
 */
export function bearerRefusalToProblemResponse({
  request,
  response,
}: {
  request: Request;
  response: Response;
}): Response {
  if (response.headers.get("content-type")?.startsWith(PROBLEM_JSON_CONTENT_TYPE)) {
    return response;
  }

  const detail = request.headers.has("authorization") ? REJECTED_BEARER_DETAIL : MISSING_BEARER_DETAIL;
  const problem = actionErrorToProblem({ request, error: new ActionError("NOT_AUTHORIZED", detail) });
  const headers = new Headers(response.headers);

  headers.delete("content-length");
  for (const [name, value] of Object.entries(problem.headers)) {
    headers.set(name, value);
  }

  return new Response(JSON.stringify(problem.body), { status: problem.status, headers });
}
