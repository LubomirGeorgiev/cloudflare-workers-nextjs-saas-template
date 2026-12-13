import { ADMIN_ALERT_SEVERITIES } from "@/lib/admin-alerts/alert-kinds";
import { ADMIN_ALERT_DEDUPE_WINDOWS } from "@/lib/admin-alerts/alert-rules";
import {
  EXTERNAL_ALERT_RESERVED_DETAIL_KEYS,
  EXTERNAL_ALERT_SENDER_DETAILS_MAX_ENTRIES,
  INGEST_CODE_PATTERN,
} from "@/lib/admin-alerts/external-alert-rules";
import { INGEST_CODE_MAX_LENGTH } from "@/constants";
import { HEARTBEAT_PING_STATUSES } from "@/lib/heartbeats/heartbeat-rules";
import { v } from "@/lib/validation";
import { heartbeatNameField } from "@/schemas/admin-heartbeats.schema";

// The machine bodies of the ingest routes. Strict, and short codes and numbers only: a sender
// cannot put free text into an alert, a push, or an email.

const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;
const RESERVED_DETAIL_KEYS: ReadonlySet<string> = new Set(EXTERNAL_ALERT_RESERVED_DETAIL_KEYS);

function ingestCodeField(description: string) {
  return v.pipe(
    v.string(),
    v.maxLength(INGEST_CODE_MAX_LENGTH),
    v.regex(INGEST_CODE_PATTERN),
    v.description(description),
  );
}

const senderDetailsSchema = v.pipe(
  v.record(
    ingestCodeField("A detail name."),
    v.union([v.pipe(v.number(), v.finite()), ingestCodeField("A short code value.")]),
  ),
  v.check(
    (details) => Object.keys(details).length <= EXTERNAL_ALERT_SENDER_DETAILS_MAX_ENTRIES,
    `At most ${EXTERNAL_ALERT_SENDER_DETAILS_MAX_ENTRIES} details`,
  ),
  v.check(
    (details) => Object.keys(details).every((key) => !RESERVED_DETAIL_KEYS.has(key)),
    `These detail names are reserved: ${EXTERNAL_ALERT_RESERVED_DETAIL_KEYS.join(", ")}`,
  ),
  v.description("Numbers and short codes only. The server sets `code` from the body."),
);

export const ingestAlertBodySchema = v.strictObject({
  severity: v.pipe(
    v.picklist(Object.values(ADMIN_ALERT_SEVERITIES)),
    v.description("`error` or `warning`."),
  ),
  code: ingestCodeField("A short code that names the failure, such as `backup.failed`."),
  occurrenceId: v.optional(ingestCodeField(
    "The id of one incident. Two incidents with the same code then get two alerts.",
  )),
  dedupeWindow: v.optional(v.pipe(
    v.picklist(Object.values(ADMIN_ALERT_DEDUPE_WINDOWS)),
    v.description("`day`: the first alert of each UTC day opens a new row."),
  )),
  details: v.optional(senderDetailsSchema),
});

export const heartbeatPingParamSchema = v.object({
  name: v.pipe(heartbeatNameField(), v.description("The name of the heartbeat check.")),
});

// An empty body is a success ping. The route reads an empty body as `{}`.
export const heartbeatPingBodySchema = v.strictObject({
  status: v.optional(
    v.pipe(v.picklist(Object.values(HEARTBEAT_PING_STATUSES)), v.description("`ok` (default) or `fail`.")),
    HEARTBEAT_PING_STATUSES.OK,
  ),
  exitCode: v.optional(v.pipe(
    v.number(),
    v.integer(),
    v.minValue(INT32_MIN),
    v.maxValue(INT32_MAX),
    v.description("The exit code of the job."),
  )),
});

// The answers say only that the write is stored. An ingest key can read nothing, so they show no row.
export const ingestAlertResultSchema = v.object({
  recorded: v.pipe(v.literal(true), v.description("Always true: D1 stored the alert.")),
});

export const heartbeatPingResultSchema = v.object({
  received: v.pipe(v.literal(true), v.description("Always true: D1 stored the ping.")),
});
