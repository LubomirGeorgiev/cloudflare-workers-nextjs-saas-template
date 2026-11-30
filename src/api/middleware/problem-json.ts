import "server-only";

import type { Context, ErrorHandler, MiddlewareHandler, NotFoundHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { validator } from "hono-openapi";

import type { ApiEnv } from "@/api/types";
import { API_JSON_BODY_MAX_BYTES } from "@/constants";
import { ActionError } from "@/lib/action-error";
import { actionErrorToProblem, PROBLEM_BY_CODE, toProblemResponse } from "@/lib/api/errors";
import { toFieldError, type ValidationIssue } from "@/lib/api/field-errors";
import { applyRateLimitHeaders } from "@/lib/api/rate-limit-headers";
import { teamIdParamSchema } from "@/schemas/api/common.schema";
import { readBoundedRequestBody } from "@/utils/bounded-request-body";

// Machine responses stay English. Clients branch on `code`. A bad path gets its own detail,
// because it is not a missing record.
const UNKNOWN_ENDPOINT_DETAIL = "Unknown API endpoint.";
const MALFORMED_BODY_DETAIL = "The request body is not valid JSON.";
const OVERSIZED_BODY_DETAIL = `The request body must be at most ${API_JSON_BODY_MAX_BYTES} bytes.`;
const NOT_JSON_BODY_DETAIL =
  "The request has a body but no JSON content type. Send it with `Content-Type: application/json`.";
// The media types Hono's JSON validator parses. It reads any other body as `{}`, which a caller
// then sees as "field required" for a field that the body does contain.
const JSON_CONTENT_TYPE_PATTERN = /^application\/([a-z-.]+\+)?json(;|$)/i;

/**
 * Hono throws `HTTPException` for a malformed or empty JSON body before our hook runs. Map it to
 * the same 400 as a rejected field, not to a 500.
 */
function toMappedError(error: unknown): unknown {
  if (error instanceof HTTPException && error.status === 400) {
    return new ActionError("INPUT_PARSE_ERROR", MALFORMED_BODY_DETAIL);
  }

  return error;
}

// Maps everything the routes throw: ActionError, RateLimitError, and unknown errors (a 500 that
// shows no internals).
export const problemJsonErrorHandler: ErrorHandler<ApiEnv> = (error, c) => {
  const response = toProblemResponse(
    actionErrorToProblem({ error: toMappedError(error), request: c.req.raw }),
  );

  // A thrown error skips the rate-limit middleware, so add the quota headers here. A 429 already
  // has them.
  applyRateLimitHeaders({ headers: response.headers, quota: c.get("rateLimitQuota") });

  return response;
};

export const problemJsonNotFoundHandler: NotFoundHandler<ApiEnv> = (c) =>
  toProblemResponse(
    actionErrorToProblem({
      error: new ActionError("NOT_FOUND", UNKNOWN_ENDPOINT_DETAIL),
      request: c.req.raw,
    }),
  );

// Handed to every `validator()` so a rejected request answers with the same problem document as
// everything else, plus one located, coded entry per rejected value.
function validationHook({
  result,
  target,
  c,
}: {
  result: { success: boolean; error?: readonly ValidationIssue[] };
  target: string;
  c: Context<ApiEnv>;
}): Response | undefined {
  if (result.success) {
    return undefined;
  }

  const problem = actionErrorToProblem({
    error: new ActionError("INPUT_PARSE_ERROR", PROBLEM_BY_CODE.INPUT_PARSE_ERROR.detail),
    request: c.req.raw,
  });
  problem.body.errors = (result.error ?? []).map((issue) => toFieldError({ issue, target }));

  return toProblemResponse(problem);
}

type ValidatorTarget = Parameters<typeof validator>[0];
type ValidatorSchema = Parameters<typeof validator>[1];

/**
 * Routes validate only through this, so a bad request always gets problem+json, not Hono's plain
 * text 400. The target tells the caller if the bad value is in the body, query, or path.
 */
export function apiValidator<Target extends ValidatorTarget, Schema extends ValidatorSchema>(
  target: Target,
  schema: Schema,
) {
  const middleware = validator(target, schema, (result, c: Context<ApiEnv>) =>
    validationHook({ result, target, c }),
  );

  return target === "json" ? withBoundedJsonBody(middleware) : middleware;
}

/**
 * Hono's JSON validator reads the full body with no limit. Read a clone first and stop at the cap,
 * so an oversized body fails before that read.
 */
function withBoundedJsonBody<Handler extends MiddlewareHandler>(validatorMiddleware: Handler): Handler {
  const bounded: MiddlewareHandler<ApiEnv> = async (c, next) => {
    const { exceededLimit, text } = await readBoundedRequestBody({
      request: c.req.raw,
      maxBytes: API_JSON_BODY_MAX_BYTES,
    });
    if (exceededLimit) {
      throw new ActionError("PAYLOAD_TOO_LARGE", OVERSIZED_BODY_DETAIL);
    }
    if (text === null) {
      throw new ActionError("INPUT_PARSE_ERROR", MALFORMED_BODY_DETAIL);
    }
    if (text.trim() !== "" && !JSON_CONTENT_TYPE_PATTERN.test(c.req.header("content-type") ?? "")) {
      throw new ActionError("INPUT_PARSE_ERROR", NOT_JSON_BODY_DETAIL);
    }

    return validatorMiddleware(c, next);
  };

  // The OpenAPI generator reads hono-openapi's metadata symbol off the handler, and the route
  // policy audit finds validators by name, so the wrapper must carry both.
  Object.defineProperty(bounded, "name", { value: validatorMiddleware.name, configurable: true });

  return Object.assign(bounded, validatorMiddleware);
}

/** `/teams/:teamId` is on most routes; this is that one validator, stated once. */
export function teamIdParam() {
  return apiValidator("param", teamIdParamSchema);
}
