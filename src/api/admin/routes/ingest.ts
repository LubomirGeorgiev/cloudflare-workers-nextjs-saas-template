import "server-only";

import { Hono, type MiddlewareHandler } from "hono";

import { ADMIN_API_TAGS } from "@/api/admin/openapi-document";
import { adminOperation } from "@/api/admin/operation";
import { apiValidator } from "@/api/middleware/problem-json";
import { credentialRateLimit } from "@/api/middleware/rate-limit";
import { jsonResponse } from "@/api/openapi";
import type { ApiEnv } from "@/api/types";
import { ADMIN_API_HEARTBEATS_SEGMENT, API_JSON_BODY_MAX_BYTES } from "@/constants";
import { ActionError } from "@/lib/action-error";
import {
  EXTERNAL_ALERT_UNREAD_CAP_PER_KEY,
  INGEST_CODE_PATTERN,
} from "@/lib/admin-alerts/external-alert-rules";
import {
  INGEST_EXTERNAL_ALERT_RESULTS,
  ingestExternalAlert,
} from "@/lib/admin-alerts/ingest-external-alert";
import { ADMIN_ALERTS_INGEST_SCOPE } from "@/lib/api/admin-scopes";
import { requirePrincipal, type ApiKeyPrincipal } from "@/lib/api/principal";
import { HEARTBEAT_PING_RESULTS, recordHeartbeatPing } from "@/lib/heartbeats/heartbeats";
import type { v } from "@/lib/validation";
import {
  heartbeatPingBodySchema,
  heartbeatPingParamSchema,
  heartbeatPingResultSchema,
  ingestAlertBodySchema,
  ingestAlertResultSchema,
} from "@/schemas/api/admin-ingest.schema";
import { queryHoldsApiKey } from "@/utils/api-key-format";
import { readBoundedRequestBody } from "@/utils/bounded-request-body";
import { RATE_LIMITS } from "@/utils/with-rate-limit";

// The machine routes of the ingest scope. Only an API key that holds that scope alone can call
// them (`mixesIngestScope`), and the admin MCP server hides them (`isReachable` in src/mcp/admin.ts).

const KEY_IN_QUERY_DETAIL =
  "The query string holds an API key. Send the key only in the `Authorization: Bearer` header. " +
  "A URL can end up in logs, so revoke this key and create a new one.";
const API_KEY_ONLY_DETAIL = "Only an internal API key can call this operation. OAuth access tokens cannot.";
const CAP_REACHED_DETAIL =
  `This key has ${EXTERNAL_ALERT_UNREAD_CAP_PER_KEY} unread external alerts, so the alert was not ` +
  "recorded. Send it again after staff read some of the alerts of this key.";
// The same answer for an unknown name and for a check of another key, so a key cannot find names.
const CHECK_NOT_FOUND_DETAIL = "No heartbeat check with this name accepts pings from this key.";
const INGEST_RATE_LIMIT = RATE_LIMITS.ADMIN_ALERT_INGEST;
const EMPTY_JSON_BODY = "{}";
const JSON_CONTENT_TYPE = "application/json";

const RATE_LIMIT_SENTENCE =
  `Each key can send ${INGEST_RATE_LIMIT.limit} requests in ${INGEST_RATE_LIMIT.windowInSeconds} ` +
  "seconds to these operations; more return `RATE_LIMITED` (429) with `retry-after`.";
const KEY_RULES_SENTENCE =
  `The key must be an internal API key whose only scope is \`${ADMIN_ALERTS_INGEST_SCOPE}\`. Send ` +
  "it only in the `Authorization: Bearer` header. A request with a key in the query string changes " +
  "nothing: it returns `BAD_REQUEST` (400), or 401 when it has no bearer header.";
const CODE_RULE = `\`${INGEST_CODE_PATTERN.source}\``;

export const adminIngestRoutes = new Hono<ApiEnv>()
  .post(
    "/alerts",
    ...adminOperation({
      operationId: "adminIngestAlert",
      tags: [ADMIN_API_TAGS.ingest],
      summary: "Send a staff alert from a machine",
      description:
        "Records one staff alert of the kind `external_alert` for a failure that a machine found, " +
        "such as a failed backup. Staff see it in the admin panel and get a Web Push. The JSON body " +
        "is strict, and holds no free text:\n" +
        "- `severity`: `error` or `warning`.\n" +
        `- \`code\`: a short code that names the failure, such as \`backup.failed\`. It matches ${CODE_RULE}.\n` +
        "- `occurrenceId` (optional): the id of one incident, with the same rule. Without it, all " +
        "alerts of one key and code are one row: a repeat adds 1 to its count and marks it unread " +
        "again. With it, each incident gets its own row.\n" +
        "- `dedupeWindow` (optional): `day`, so the first alert of each UTC day opens a new row.\n" +
        "- `details` (optional): up to 15 names with a number or a short code each. `code` is a " +
        "reserved name.\n\n" +
        "Returns `{\"recorded\": true}` only after the alert is stored. On a 5xx, send the same " +
        "request again: a repeat only adds to the count. When this key already has " +
        `${EXTERNAL_ALERT_UNREAD_CAP_PER_KEY} unread external alerts, the operation returns ` +
        "`RATE_LIMITED` (429) and records nothing until staff read some of them. " +
        `${RATE_LIMIT_SENTENCE} ${KEY_RULES_SENTENCE}`,
      scope: ADMIN_ALERTS_INGEST_SCOPE,
      responses: {
        200: jsonResponse({ description: "The alert is stored.", schema: ingestAlertResultSchema }),
      },
    }),
    refuseKeyInQuery(),
    credentialRateLimit("ADMIN_ALERT_INGEST"),
    apiValidator("json", ingestAlertBodySchema),
    async (c) => {
      const result = await ingestExternalAlert({ keyId: requireApiKeyPrincipal().keyId, body: c.req.valid("json") });

      if (result === INGEST_EXTERNAL_ALERT_RESULTS.CAP_REACHED) {
        throw new ActionError("RATE_LIMITED", CAP_REACHED_DETAIL);
      }

      return c.json({ recorded: true } satisfies v.InferOutput<typeof ingestAlertResultSchema>);
    },
  )
  .post(
    `/${ADMIN_API_HEARTBEATS_SEGMENT}/:name`,
    ...adminOperation({
      operationId: "adminPingHeartbeat",
      tags: [ADMIN_API_TAGS.ingest],
      summary: "Send a heartbeat ping",
      description:
        "Tells the server that a scheduled job ran. Staff create each heartbeat check in the admin " +
        "panel, with a name, an interval, a grace time, and the one key that may ping it. When no " +
        "ping comes within the interval plus the grace time, staff get a `heartbeat_missed` alert.\n" +
        "- No body, or `{\"status\":\"ok\"}`: the job succeeded. A check that was missed or failed " +
        "records `heartbeat_recovered`.\n" +
        "- `{\"status\":\"fail\",\"exitCode\":1}`: the job failed. Records `heartbeat_failed` at once. " +
        "`exitCode` is optional.\n\n" +
        "Send a body with `Content-Type: application/json`. An empty body is an `ok` ping, with or " +
        "without that header. A paused check stores the ping and " +
        "records no alert. Returns `{\"received\": true}` only after the ping is stored. On a 5xx, " +
        "send the same request again. An unknown name and a check of another key both return " +
        `\`NOT_FOUND\` (404). ${RATE_LIMIT_SENTENCE} ${KEY_RULES_SENTENCE}`,
      scope: ADMIN_ALERTS_INGEST_SCOPE,
      responses: {
        200: jsonResponse({ description: "The ping is stored.", schema: heartbeatPingResultSchema }),
      },
    }),
    refuseKeyInQuery(),
    credentialRateLimit("ADMIN_ALERT_INGEST"),
    apiValidator("param", heartbeatPingParamSchema),
    emptyBodyAsEmptyObject(),
    apiValidator("json", heartbeatPingBodySchema),
    async (c) => {
      const { name } = c.req.valid("param");
      const { status, exitCode } = c.req.valid("json");
      const result = await recordHeartbeatPing({
        name,
        keyId: requireApiKeyPrincipal().keyId,
        status,
        exitCode: exitCode ?? null,
      });

      if (result === HEARTBEAT_PING_RESULTS.NOT_FOUND) {
        throw new ActionError("NOT_FOUND", CHECK_NOT_FOUND_DETAIL);
      }

      return c.json({ received: true } satisfies v.InferOutput<typeof heartbeatPingResultSchema>);
    },
  );

/** Runs after the scope guard, before the ingest bucket and any write. */
function refuseKeyInQuery(): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    if (queryHoldsApiKey(new URL(c.req.url).searchParams)) {
      throw new ActionError("BAD_REQUEST", KEY_IN_QUERY_DETAIL);
    }

    await next();
  };
}

// Hono reads a JSON content type with no body as malformed JSON. A ping with no body is an `ok` ping.
function emptyBodyAsEmptyObject(): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const { text } = await readBoundedRequestBody({ request: c.req.raw, maxBytes: API_JSON_BODY_MAX_BYTES });

    if (text?.trim() === "") {
      const headers = new Headers(c.req.raw.headers);

      // A string body alone gets a `text/plain` type, which the JSON validator refuses.
      headers.set("content-type", JSON_CONTENT_TYPE);
      c.req.raw = new Request(c.req.raw, { body: EMPTY_JSON_BODY, headers });
    }

    await next();
  };
}

// OAuth consent never grants the ingest scope (`clampAdminScopesForConsent`). This check keeps a
// key id for the cap and the check owner even if that rule changes.
function requireApiKeyPrincipal(): ApiKeyPrincipal {
  const principal = requirePrincipal();

  if (principal.kind !== "api-key") {
    throw new ActionError("FORBIDDEN", API_KEY_ONLY_DETAIL);
  }

  return principal;
}
