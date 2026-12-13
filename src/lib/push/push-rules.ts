import { PUSH_ENDPOINT_MAX_LENGTH } from "@/constants";
import {
  ADMIN_ALERT_SEVERITIES,
  ADMIN_ALERT_SEVERITY_LABELS,
  ADMIN_ALERT_SOURCES,
  type AdminAlertDetails,
  type AdminAlertSeverity,
  selectAdminAlertKindSource,
} from "@/lib/admin-alerts/alert-kinds";
import { selectAdminAlertPath, selectAlertTitle } from "@/lib/admin-alerts/alert-rules";

// The push services of the browsers that the admin panel supports. A subscription with another
// endpoint is refused, so the Worker never sends a signed request to a host that a caller picked.
// A `*.` entry matches each subdomain of the rest, not the bare domain.
const PUSH_ENDPOINT_HOSTS = [
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "*.push.apple.com",
  "*.notify.windows.com",
  "*.push.services.mozilla.com",
] as const;

// Only these detail keys go into the notification text. Other details can name teams or ids.
const PUSH_BODY_DETAIL_KEYS = ["code", "check"] as const;

const WILDCARD_PREFIX = "*.";
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_SERVER_ERROR_MIN = 500;
const BODY_SEPARATOR = " · ";
const ALERT_EMAIL_DEDUPE_PREFIX = "admin-alert:";
const COMMENT_EMAIL_DEDUPE_PREFIX = "admin-alert-comment:";
const COMMENT_PUSH_BODY = "Open the alert to read the comment.";

/** Which alerts a device gets: none, errors only, or errors and warnings. */
export const PUSH_SEVERITY_LEVELS = {
  OFF: "off",
  ERRORS: "errors",
  ALL: "all",
} as const;

/** The service worker that made a push subscription. Each feature reads only its own devices. */
export const PUSH_CHANNELS = {
  ADMIN: "admin",
  USER: "user",
} as const;

/** Why the Worker sent nothing to a device. A retry fixes none of them. */
export const WEB_PUSH_REFUSALS = {
  NOT_CONFIGURED: "not_configured",
  ENDPOINT_NOT_ALLOWED: "endpoint_not_allowed",
  BAD_SUBSCRIPTION_KEYS: "bad_subscription_keys",
  PAYLOAD_TOO_LARGE: "payload_too_large",
  VAPID_SIGNING_FAILED: "vapid_signing_failed",
} as const;

/** The one rule for whether a device gets an alert. The push job and the settings page use it. */
export function shouldPushToDevice({
  alert,
  device,
}: {
  alert: { kind: string; severity: AdminAlertSeverity };
  device: PushDeviceSettings;
}): boolean {
  if (device.severityLevel === PUSH_SEVERITY_LEVELS.OFF) {
    return false;
  }

  if (device.severityLevel === PUSH_SEVERITY_LEVELS.ERRORS && alert.severity !== ADMIN_ALERT_SEVERITIES.ERROR) {
    return false;
  }

  const sourceEnabled = selectAdminAlertKindSource(alert.kind) === ADMIN_ALERT_SOURCES.EXTERNAL
    ? device.externalEnabled
    : device.internalEnabled;

  return sourceEnabled && !device.disabledKinds.includes(alert.kind);
}

/**
 * The rule for whether a device gets a comment or a mention. Null is on. The severity settings do
 * not apply: a comment is a message to a person, not an alert.
 */
export function shouldPushCommentToDevice(device: { commentsEnabled: boolean | null }): boolean {
  return device.commentsEnabled !== false;
}

/**
 * The notification for one alert. The text holds the severity, the kind title, and the `code` or
 * `check` detail only. The tag is the alert id, so a second send replaces the first on the device.
 */
export function buildAlertPushPayload({
  alert,
}: {
  alert: { id: string; kind: string; severity: AdminAlertSeverity; details: AdminAlertDetails | null };
}): AlertPushPayload {
  const title = selectAlertTitle(alert.kind);
  const detail = PUSH_BODY_DETAIL_KEYS
    .map((key) => alert.details?.[key])
    .find((value) => value !== undefined);
  const bodyParts = [ADMIN_ALERT_SEVERITY_LABELS[alert.severity], title];

  if (detail !== undefined) {
    bodyParts.push(String(detail));
  }

  return {
    title,
    body: bodyParts.join(BODY_SEPARATOR),
    url: selectAdminAlertPath(alert.id),
    tag: alert.id,
    severity: alert.severity,
  };
}

/**
 * The notification for one comment: who wrote it and on which alert, never the comment text. The
 * tag is the comment id, so a second send for the same comment replaces the first on the device.
 */
export function buildCommentPushPayload({
  alertId,
  commentId,
  text,
}: {
  alertId: string;
  commentId: string;
  text: string;
}): AlertPushPayload {
  return {
    title: text,
    body: COMMENT_PUSH_BODY,
    url: selectAdminAlertPath(alertId),
    tag: commentId,
    // A comment is not urgent: the warning severity gives the normal push urgency.
    severity: ADMIN_ALERT_SEVERITIES.WARNING,
  };
}

/** A send that the Worker refused before any fetch. */
export function buildWebPushRefusal(refusal: WebPushRefusal): WebPushResult {
  return { ok: false, gone: false, status: 0, transient: false, refusal };
}

/** A push service answer that can pass on a later try: a rate limit or a server error. */
export function isTransientPushStatus(status: number): boolean {
  return status === HTTP_TOO_MANY_REQUESTS || status >= HTTP_SERVER_ERROR_MIN;
}

/**
 * The retry rule of the push job: retry only when no device got the alert and each failure can
 * pass on a retry. The email does not count: its dedupe key stops a second send on the retry.
 */
export function shouldRetryAlertPush({ sends }: { sends: readonly DeviceSendResult[] }): boolean {
  return sends.length > 0 && sends.every(({ result }) => !result.ok && result.transient);
}

/** Splits the devices by the result of their send. Each result carries its own device id. */
export function groupPushResults({ sends }: { sends: readonly DeviceSendResult[] }): PushResultGroups {
  const groups: PushResultGroups = { succeededIds: [], failedIds: [], goneIds: [] };

  for (const { deviceId, result } of sends) {
    if (result.ok) {
      groups.succeededIds.push(deviceId);
    } else if (result.gone) {
      groups.goneIds.push(deviceId);
    } else {
      groups.failedIds.push(deviceId);
    }
  }

  return groups;
}

/**
 * The dedupe key of one admin alert email: one for each occurrence and recipient. A retry of the
 * push job queues the email again, and the email job skips a key that it already sent.
 */
export function buildAlertEmailDedupeKey({
  alertId,
  deliveryVersion,
  userId,
}: {
  alertId: string;
  deliveryVersion: number;
  userId: string;
}): string {
  return `${ALERT_EMAIL_DEDUPE_PREFIX}${alertId}:${deliveryVersion}:${userId}`;
}

/**
 * The dedupe key of one comment email: one for each notify job and recipient. A retry of the job
 * queues the email again, and the email job skips a key that it already sent.
 */
export function buildCommentEmailDedupeKey({
  commentId,
  deliveryVersion,
  userId,
}: {
  commentId: string;
  deliveryVersion: number;
  userId: string;
}): string {
  return `${COMMENT_EMAIL_DEDUPE_PREFIX}${commentId}:${deliveryVersion}:${userId}`;
}

/** Accepts only an https URL on a known push service, with no port, user, or password. */
export function isAllowedPushEndpoint(endpoint: string): boolean {
  if (endpoint.length > PUSH_ENDPOINT_MAX_LENGTH || !URL.canParse(endpoint)) {
    return false;
  }

  const url = new URL(endpoint);

  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "") {
    return false;
  }

  return PUSH_ENDPOINT_HOSTS.some((pattern) => matchesHost({ hostname: url.hostname, pattern }));
}

function matchesHost({ hostname, pattern }: { hostname: string; pattern: string }): boolean {
  if (!pattern.startsWith(WILDCARD_PREFIX)) {
    return hostname === pattern;
  }

  const suffix = pattern.slice(WILDCARD_PREFIX.length - 1);

  return hostname.endsWith(suffix) && hostname.length > suffix.length;
}

export type PushChannel = typeof PUSH_CHANNELS[keyof typeof PUSH_CHANNELS];

export type PushSeverityLevel = typeof PUSH_SEVERITY_LEVELS[keyof typeof PUSH_SEVERITY_LEVELS];

export interface PushDeviceSettings {
  severityLevel: PushSeverityLevel;
  internalEnabled: boolean;
  externalEnabled: boolean;
  /** The kinds that this device does not get. A new kind is on by default. */
  disabledKinds: readonly string[];
}

export interface AlertPushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
  severity: AdminAlertSeverity;
}

type WebPushRefusal = typeof WEB_PUSH_REFUSALS[keyof typeof WEB_PUSH_REFUSALS];

/**
 * The result of one send. `gone` (404 or 410) means the device unsubscribed. `transient` means a
 * later try can pass: no answer (status 0), a timeout, a rate limit, or a server error.
 */
export type WebPushResult = { ok: true } | WebPushFailure | WebPushRefusalResult;

/** The push service answered with an error, or did not answer (status 0). */
interface WebPushFailure {
  ok: false;
  gone: boolean;
  status: number;
  transient: boolean;
  refusal?: never;
}

/** The Worker did not send. The fields of a failure stay, so a caller that reads them still works. */
interface WebPushRefusalResult {
  ok: false;
  gone: false;
  status: 0;
  transient: false;
  refusal: WebPushRefusal;
}

export interface DeviceSendResult {
  deviceId: string;
  result: WebPushResult;
}

interface PushResultGroups {
  succeededIds: string[];
  failedIds: string[];
  goneIds: string[];
}
