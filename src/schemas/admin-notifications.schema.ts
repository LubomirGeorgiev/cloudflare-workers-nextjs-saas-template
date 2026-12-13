import { ADMIN_ALERT_KINDS, type AdminAlertKind } from "@/lib/admin-alerts/alert-kinds";
import {
  PUSH_AUTH_MAX_LENGTH,
  PUSH_DEVICE_NAME_MAX_LENGTH,
  PUSH_ENDPOINT_MAX_LENGTH,
  PUSH_P256DH_MAX_LENGTH,
} from "@/constants";
import { isAllowedPushEndpoint, PUSH_SEVERITY_LEVELS } from "@/lib/push/push-rules";
import { trimmedString, v } from "@/lib/validation";
import { idField } from "@/schemas/fields";

// Staff-only inputs, so messages are inline English, as in `admin-api-key.schema.ts`.

const ADMIN_ALERT_KIND_NAMES = Object.keys(ADMIN_ALERT_KINDS) as AdminAlertKind[];
const BASE64URL = /^[A-Za-z0-9_-]+$/;

const deviceNameField = trimmedString({
  min: 1,
  max: PUSH_DEVICE_NAME_MAX_LENGTH,
  minMessage: "A device name is required",
  maxMessage: `A device name must be at most ${PUSH_DEVICE_NAME_MAX_LENGTH} characters`,
});

function base64UrlField({ max, label }: { max: number; label: string }) {
  return v.pipe(
    v.string(`The ${label} key is required`),
    v.minLength(1, `The ${label} key is required`),
    v.maxLength(max, `The ${label} key is too long`),
    v.regex(BASE64URL, `The ${label} key must be base64url`),
  );
}

/** The shape of `PushSubscription.toJSON()`, plus a name. Other fields are dropped. */
export const savePushSubscriptionSchema = v.object({
  endpoint: v.pipe(
    v.string("The push endpoint is required"),
    v.maxLength(PUSH_ENDPOINT_MAX_LENGTH, "The push endpoint is too long"),
    v.check(isAllowedPushEndpoint, "This browser uses a push service that this site does not support"),
  ),
  keys: v.object({
    p256dh: base64UrlField({ max: PUSH_P256DH_MAX_LENGTH, label: "p256dh" }),
    auth: base64UrlField({ max: PUSH_AUTH_MAX_LENGTH, label: "auth" }),
  }),
  deviceName: deviceNameField,
});

/**
 * A patch: only the fields that one control changed, so a save never writes a stale copy of the
 * other fields. A kind goes alone with its new state, as the stored list can change in between.
 */
export const updatePushDeviceSettingsSchema = v.pipe(
  v.object({
    subscriptionId: idField("Device ID is required"),
    deviceName: v.optional(deviceNameField),
    severityLevel: v.optional(v.picklist(Object.values(PUSH_SEVERITY_LEVELS))),
    internalEnabled: v.optional(v.boolean()),
    externalEnabled: v.optional(v.boolean()),
    // The "Comments and mentions" switch. The severity level does not apply to it.
    commentsEnabled: v.optional(v.boolean()),
    kindChange: v.optional(v.object({
      kind: v.picklist(ADMIN_ALERT_KIND_NAMES),
      enabled: v.boolean(),
    })),
  }),
  v.check(
    (input) => Object.entries(input).some(([key, value]) => key !== "subscriptionId" && value !== undefined),
    "Nothing to change",
  ),
);

/** For "Send test" and "Remove device". */
export const pushSubscriptionIdSchema = v.object({
  subscriptionId: idField("Device ID is required"),
});

/** A patch: each switch saves only its own field. */
export const updateAdminEmailPreferenceSchema = v.pipe(
  v.object({
    emailErrorsEnabled: v.optional(v.boolean()),
    emailCommentsEnabled: v.optional(v.boolean()),
  }),
  v.check(
    (input) => input.emailErrorsEnabled !== undefined || input.emailCommentsEnabled !== undefined,
    "Nothing to change",
  ),
);

export type SavePushSubscriptionSchema = v.InferOutput<typeof savePushSubscriptionSchema>;
export type UpdatePushDeviceSettingsSchema = v.InferOutput<typeof updatePushDeviceSettingsSchema>;
export type PushSubscriptionIdSchema = v.InferOutput<typeof pushSubscriptionIdSchema>;
export type UpdateAdminEmailPreferenceSchema = v.InferOutput<typeof updateAdminEmailPreferenceSchema>;
