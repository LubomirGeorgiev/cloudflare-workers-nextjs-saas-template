import {
  HEARTBEAT_GRACE_MAX_SECONDS,
  HEARTBEAT_GRACE_MIN_SECONDS,
  HEARTBEAT_INTERVAL_MAX_SECONDS,
  HEARTBEAT_INTERVAL_MIN_SECONDS,
  HEARTBEAT_NAME_PATTERN,
} from "@/lib/heartbeats/heartbeat-rules";
import { HEARTBEAT_NAME_MAX_LENGTH } from "@/constants";
import { v } from "@/lib/validation";
import { apiKeyIdField } from "@/schemas/api-key.schema";
import { idField } from "@/schemas/fields";

// Staff-only inputs, so messages are inline English, as in `admin-api-key.schema.ts`.

// A URL client resolves "." and ".." as path steps, so such a name can never get a ping.
const DOT_SEGMENT = /^\.{1,2}$/;

/** The check name: one segment of the ping URL. The ingest route validates it with this field too. */
export function heartbeatNameField() {
  return v.pipe(
    v.string("A name is required"),
    v.maxLength(HEARTBEAT_NAME_MAX_LENGTH, `A name must be at most ${HEARTBEAT_NAME_MAX_LENGTH} characters`),
    v.regex(HEARTBEAT_NAME_PATTERN, "Use lowercase letters, digits, dots, dashes, and underscores"),
    v.check((name) => !DOT_SEGMENT.test(name), "A name cannot be only dots"),
  );
}

const heartbeatCheckFields = {
  name: heartbeatNameField(),
  intervalSeconds: v.pipe(
    v.number("The interval must be a number of seconds"),
    v.integer("The interval must be a whole number of seconds"),
    v.minValue(HEARTBEAT_INTERVAL_MIN_SECONDS, `The interval must be at least ${HEARTBEAT_INTERVAL_MIN_SECONDS} seconds`),
    v.maxValue(HEARTBEAT_INTERVAL_MAX_SECONDS, `The interval must be at most ${HEARTBEAT_INTERVAL_MAX_SECONDS} seconds`),
  ),
  graceSeconds: v.pipe(
    v.number("The grace time must be a number of seconds"),
    v.integer("The grace time must be a whole number of seconds"),
    v.minValue(HEARTBEAT_GRACE_MIN_SECONDS, `The grace time must be at least ${HEARTBEAT_GRACE_MIN_SECONDS} seconds`),
    v.maxValue(HEARTBEAT_GRACE_MAX_SECONDS, `The grace time must be at most ${HEARTBEAT_GRACE_MAX_SECONDS} seconds`),
  ),
  // The one ingest-only key that may ping this check. The service checks that it is one.
  apiKeyId: apiKeyIdField(),
};

export const createHeartbeatCheckSchema = v.object(heartbeatCheckFields);

export const updateHeartbeatCheckSchema = v.object({
  checkId: idField("Check ID is required"),
  ...heartbeatCheckFields,
});

export const heartbeatCheckIdSchema = v.object({
  checkId: idField("Check ID is required"),
});

export const setHeartbeatCheckPausedSchema = v.object({
  checkId: idField("Check ID is required"),
  paused: v.boolean(),
});

export type CreateHeartbeatCheckSchema = v.InferOutput<typeof createHeartbeatCheckSchema>;
export type UpdateHeartbeatCheckSchema = v.InferOutput<typeof updateHeartbeatCheckSchema>;
export type HeartbeatCheckIdSchema = v.InferOutput<typeof heartbeatCheckIdSchema>;
export type SetHeartbeatCheckPausedSchema = v.InferOutput<typeof setHeartbeatCheckPausedSchema>;
