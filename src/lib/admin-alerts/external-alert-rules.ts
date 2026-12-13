import { ADMIN_ALERT_DEDUPE_WINDOWS, type AdminAlertDedupeWindow } from "@/lib/admin-alerts/alert-rules";
import type { AdminAlertDetails, AdminAlertSeverity } from "@/lib/admin-alerts/alert-kinds";
import type { RecordAdminAlertParams } from "@/lib/admin-alerts/record-admin-alert";

/** Above this count of unread `external_alert` rows, a key gets 429 until staff read some. */
export const EXTERNAL_ALERT_UNREAD_CAP_PER_KEY = 50;

// A short machine code: the alert `code`, the sender `occurrenceId`, and a heartbeat check name.
export const INGEST_CODE_PATTERN = /^[a-z0-9_.-]{1,64}$/;

// The server sets these detail keys. A sender detail with one of these names is refused.
export const EXTERNAL_ALERT_RESERVED_DETAIL_KEYS = ["code"] as const;
// `boundAlertDetails` keeps 16 entries, and the server adds one.
export const EXTERNAL_ALERT_SENDER_DETAILS_MAX_ENTRIES = 15;

const OCCURRENCE_SEPARATOR = ":";

/**
 * The alert for one ingest request. One row for each key and code, and one for each sender
 * occurrence id when the sender sends one. The server sets `code` in the details.
 */
export function selectExternalAlert({
  keyId,
  body,
}: {
  keyId: string;
  body: ExternalAlertInput;
}): RecordAdminAlertParams {
  const occurrenceParts = [keyId, body.code];

  if (body.occurrenceId !== undefined) {
    occurrenceParts.push(body.occurrenceId);
  }

  return {
    kind: "external_alert",
    severity: body.severity,
    subjectId: keyId,
    occurrenceId: occurrenceParts.join(OCCURRENCE_SEPARATOR),
    details: { ...body.details, code: body.code },
    ...(body.dedupeWindow === undefined ? {} : { dedupeWindow: body.dedupeWindow }),
  };
}

/** One warning a day for each key that the cap stops, so a flood makes one row. */
export function selectExternalAlertCapAlert({ keyId }: { keyId: string }): RecordAdminAlertParams {
  return {
    kind: "external_alert_cap_reached",
    subjectId: keyId,
    details: { cap: EXTERNAL_ALERT_UNREAD_CAP_PER_KEY },
    dedupeWindow: ADMIN_ALERT_DEDUPE_WINDOWS.DAY,
  };
}

interface ExternalAlertInput {
  severity: AdminAlertSeverity;
  code: string;
  occurrenceId?: string;
  dedupeWindow?: AdminAlertDedupeWindow;
  details?: AdminAlertDetails;
}
