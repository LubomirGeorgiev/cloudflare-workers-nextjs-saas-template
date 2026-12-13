import {
  ADMIN_ALERTS_PATH,
  ADMIN_API_DOCS_PATH,
  ADMIN_HEARTBEATS_PATH,
  ADMIN_JOBS_PATH,
  ADMIN_SYSTEM_PATH,
  ADMIN_TEAMS_PATH,
  ADMIN_USERS_LIST_PATH,
  ADMIN_USERS_PATH,
  DAY_IN_MS,
} from "@/constants";
import {
  ADMIN_ALERT_KINDS,
  ADMIN_ALERT_SEVERITIES,
  type AdminAlertDetails,
  type AdminAlertKind,
  type AdminAlertSeverity,
  type AdminAlertSubjectType,
  isAdminAlertKind,
} from "@/lib/admin-alerts/alert-kinds";

/** A read alert is deleted when its last occurrence is older than this. */
export const READ_ADMIN_ALERT_RETENTION_DAYS = 90;
/** An unread warning is deleted when its last occurrence is older than this. Unread errors stay. */
export const UNREAD_WARNING_ADMIN_ALERT_RETENTION_DAYS = 180;

export const ADMIN_ALERT_LIST_DEFAULT_LIMIT = 25;
export const ADMIN_ALERT_LIST_MAX_LIMIT = 100;
/** Room for the read flag, a millisecond timestamp, and an id of `ID_MAX_LENGTH`. */
export const ADMIN_ALERT_CURSOR_MAX_LENGTH = 300;

// The bounds keep `details` small. They do not make a value safe: callers pass numbers and codes only.
const DETAILS_MAX_ENTRIES = 16;
const DETAILS_KEY_MAX_LENGTH = 64;
const DETAILS_CODE_MAX_LENGTH = 64;

const DEDUPE_KEY_SEPARATOR = ":";
const NO_SUBJECT_ID = "-";
const CURSOR_SEPARATOR = ".";
const BADGE_MAX_COUNT = 99;

export const ADMIN_ALERT_DEDUPE_WINDOWS = {
  DAY: "day",
} as const;

/** The targets of a bulk mark-read. `all` is explicit, so an empty body marks nothing. */
export const ADMIN_ALERT_BULK_READ_TARGETS = {
  ALL: "all",
  ...ADMIN_ALERT_SEVERITIES,
} as const;

export const ADMIN_ALERT_LIST_STATES = {
  UNREAD: "unread",
  READ: "read",
  ALL: "all",
} as const;

export const MARK_ADMIN_ALERT_READ_RESULTS = {
  MARKED: "marked",
  ALREADY_READ: "already_read",
  COUNT_CHANGED: "count_changed",
  NOT_FOUND: "not_found",
} as const;

export const ADMIN_ALERT_LOG_EVENT = "admin_alert";

/**
 * One alert row for each key. The occurrence id names the incident, and the subject id stands in
 * when there is none. With a window, the first event of each UTC day opens a new row.
 */
export function buildAlertDedupeKey({
  kind,
  subjectId,
  occurrenceId,
  window,
  now = new Date(),
}: {
  kind: AdminAlertKind;
  subjectId: string | null;
  occurrenceId?: string;
  window?: AdminAlertDedupeWindow;
  now?: Date;
}): string {
  const parts = [kind, occurrenceId ?? subjectId ?? NO_SUBJECT_ID];

  if (window === ADMIN_ALERT_DEDUPE_WINDOWS.DAY) {
    parts.push(now.toISOString().slice(0, 10));
  }

  return parts.join(DEDUPE_KEY_SEPARATOR);
}

/** The admin page for the subject of an alert. The path has no locale prefix. */
export function selectAlertHref({
  subjectType,
  subjectId,
}: {
  subjectType: AdminAlertSubjectType;
  subjectId: string | null;
}): string {
  return SUBJECT_HREFS[subjectType](subjectId);
}

/** The page of one alert, without a locale prefix. The id stays the same when the alert reopens. */
export function selectAdminAlertPath(alertId: string): string {
  return `${ADMIN_ALERTS_PATH}/${encodeURIComponent(alertId)}`;
}

/** The English title of a kind. A stored kind that the registry no longer has shows as itself. */
export function selectAlertTitle(kind: string): string {
  return isAdminAlertKind(kind) ? ADMIN_ALERT_KINDS[kind].title : kind;
}

/** The retention rule. A row is expired when its `lastSeenAt` is before the cutoff for its state. */
export function selectExpiredAlertCutoffs({ now }: { now: Date }): AdminAlertExpiryCutoffs {
  return {
    readBefore: new Date(now.getTime() - READ_ADMIN_ALERT_RETENTION_DAYS * DAY_IN_MS),
    unreadWarningBefore: new Date(now.getTime() - UNREAD_WARNING_ADMIN_ALERT_RETENTION_DAYS * DAY_IN_MS),
  };
}

/**
 * The severity of one row. A sender severity counts only for a kind marked `severityFromSender`,
 * so a wrong caller cannot turn an internal warning into an error.
 */
export function selectAlertSeverity({
  kind,
  severity,
}: {
  kind: AdminAlertKind;
  severity?: AdminAlertSeverity;
}): AdminAlertSeverity {
  const definition: { severity: AdminAlertSeverity; severityFromSender?: true } = ADMIN_ALERT_KINDS[kind];

  return definition.severityFromSender && severity ? severity : definition.severity;
}

/** Keeps finite numbers and short codes, up to a fixed count. Returns null when nothing is left. */
export function boundAlertDetails(details: AdminAlertDetails | undefined): AdminAlertDetails | null {
  if (!details) {
    return null;
  }

  const kept = Object.entries(details)
    .filter(([key, value]) => key.length <= DETAILS_KEY_MAX_LENGTH && isDetailValue(value))
    .slice(0, DETAILS_MAX_ENTRIES);

  return kept.length > 0 ? Object.fromEntries(kept) : null;
}

/** The one structured log line for each alert. `cf o11y telemetry query` filters on `event`. */
export function buildAdminAlertLogLine({
  kind,
  severity,
  subjectType,
  subjectId,
  teamId,
  details,
}: {
  kind: AdminAlertKind;
  severity: AdminAlertSeverity;
  subjectType: AdminAlertSubjectType;
  subjectId: string | null;
  teamId: string | null;
  details: AdminAlertDetails | null;
}): string {
  return JSON.stringify({
    event: ADMIN_ALERT_LOG_EVENT,
    kind,
    severity,
    subjectType,
    subjectId,
    teamId,
    details,
  });
}

export function encodeAlertCursor({ isRead, lastSeenAt, id }: AdminAlertCursor): string {
  return [isRead ? "1" : "0", String(lastSeenAt.getTime()), id].join(CURSOR_SEPARATOR);
}

/** Returns null for a cursor that this module did not write, so the list starts at the top. */
export function decodeAlertCursor(cursor: string): AdminAlertCursor | null {
  const [readFlag, timestamp = "", ...idParts] = cursor.split(CURSOR_SEPARATOR);
  const id = idParts.join(CURSOR_SEPARATOR);
  // `Number("")` is 0, and a safe integer can still be outside the Date range.
  const lastSeenAtMs = timestamp === "" ? Number.NaN : Number(timestamp);
  const lastSeenAt = new Date(lastSeenAtMs);

  if (
    (readFlag !== "0" && readFlag !== "1")
    || !Number.isSafeInteger(lastSeenAtMs)
    || Number.isNaN(lastSeenAt.getTime())
    || id.length === 0
  ) {
    return null;
  }

  return { isRead: readFlag === "1", lastSeenAt, id };
}

/** The sidebar badge has room for a short number. */
export function formatUnreadBadgeCount(total: number): string {
  return total > BADGE_MAX_COUNT ? `${BADGE_MAX_COUNT}+` : String(total);
}

function isDetailValue(value: unknown): value is number | string {
  return (typeof value === "number" && Number.isFinite(value))
    || (typeof value === "string" && value.length <= DETAILS_CODE_MAX_LENGTH);
}

// A new subject type does not compile until it declares its admin page here.
const SUBJECT_HREFS = {
  team: (subjectId) => subjectId ? `${ADMIN_TEAMS_PATH}/${encodeURIComponent(subjectId)}` : ADMIN_TEAMS_PATH,
  user: (subjectId) => subjectId ? `${ADMIN_USERS_PATH}/${encodeURIComponent(subjectId)}` : ADMIN_USERS_LIST_PATH,
  scheduled_job: () => ADMIN_JOBS_PATH,
  system: () => ADMIN_SYSTEM_PATH,
  // The ingest key is listed with the other internal keys on the API page.
  ingest_key: () => ADMIN_API_DOCS_PATH,
  heartbeat_check: () => ADMIN_HEARTBEATS_PATH,
} satisfies Record<AdminAlertSubjectType, (subjectId: string | null) => string>;

export type AdminAlertDedupeWindow =
  typeof ADMIN_ALERT_DEDUPE_WINDOWS[keyof typeof ADMIN_ALERT_DEDUPE_WINDOWS];
export type AdminAlertListState = typeof ADMIN_ALERT_LIST_STATES[keyof typeof ADMIN_ALERT_LIST_STATES];
export type MarkAdminAlertReadResult =
  typeof MARK_ADMIN_ALERT_READ_RESULTS[keyof typeof MARK_ADMIN_ALERT_READ_RESULTS];
export type AdminAlertBulkReadTarget =
  typeof ADMIN_ALERT_BULK_READ_TARGETS[keyof typeof ADMIN_ALERT_BULK_READ_TARGETS];

interface AdminAlertExpiryCutoffs {
  readBefore: Date;
  unreadWarningBefore: Date;
}

export interface AdminAlertCursor {
  isRead: boolean;
  lastSeenAt: Date;
  id: string;
}
