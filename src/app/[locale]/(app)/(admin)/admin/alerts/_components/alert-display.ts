import {
  ADMIN_ALERT_SUBJECT_TYPES,
  type AdminAlertDetails,
  type AdminAlertSubjectType,
} from "@/lib/admin-alerts/alert-kinds";

// The table row has room for one short line. The rest shows as "+N more".
const DETAILS_LINE_MAX_ENTRIES = 4;
const DETAILS_SEPARATOR = " · ";
// The detail keys that the origin line shows. The details line leaves them out.
const CODE_DETAIL = "code";
const CHECK_DETAIL = "check";
const DELETED_KEY_LABEL = "deleted key";

/**
 * Where an external alert came from: the sender code and key name of an ingest key alert, or the
 * check name of a heartbeat alert. The rest of the details goes to the details line. Not the
 * registry `source` of the kind (`selectAdminAlertKindSource`).
 */
export function selectAlertOrigin(alert: {
  subjectType: AdminAlertSubjectType;
  subjectKeyName: string | null;
  details: AdminAlertDetails | null;
}): { originLine: string | null; detailsLine: string | null } {
  const details = alert.details ?? {};

  if (alert.subjectType === ADMIN_ALERT_SUBJECT_TYPES.INGEST_KEY) {
    const keyName = alert.subjectKeyName ?? DELETED_KEY_LABEL;
    const code = details[CODE_DETAIL];
    const parts = code === undefined ? [`Key: ${keyName}`] : [`Code: ${code}`, `Key: ${keyName}`];

    return {
      originLine: parts.join(DETAILS_SEPARATOR),
      detailsLine: formatAlertDetails(omitDetail({ details, key: CODE_DETAIL })),
    };
  }

  if (alert.subjectType === ADMIN_ALERT_SUBJECT_TYPES.HEARTBEAT_CHECK && details[CHECK_DETAIL] !== undefined) {
    return {
      originLine: `Check: ${details[CHECK_DETAIL]}`,
      detailsLine: formatAlertDetails(omitDetail({ details, key: CHECK_DETAIL })),
    };
  }

  return { originLine: null, detailsLine: formatAlertDetails(alert.details) };
}

/** One short line from the numbers and codes in `details`, or null when there are none. */
export function formatAlertDetails(details: AdminAlertDetails | null): string | null {
  const entries = Object.entries(details ?? {});

  if (entries.length === 0) {
    return null;
  }

  const shown = entries
    .slice(0, DETAILS_LINE_MAX_ENTRIES)
    .map(([key, value]) => `${key}: ${value}`);
  const hiddenCount = entries.length - shown.length;

  if (hiddenCount > 0) {
    shown.push(`+${hiddenCount} more`);
  }

  return shown.join(DETAILS_SEPARATOR);
}

function omitDetail({ details, key }: { details: AdminAlertDetails; key: string }): AdminAlertDetails {
  return Object.fromEntries(Object.entries(details).filter(([name]) => name !== key));
}
