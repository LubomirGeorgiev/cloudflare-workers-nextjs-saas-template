// The one registry of admin alert kinds. To add a kind, add one entry here and call
// `recordAdminAlert` next to the log line of the failure. Add a kind only when a person can act on
// it. A refusal, a rate limit, or a retry that will succeed belongs in the logs.

export const ADMIN_ALERT_SEVERITIES = {
  ERROR: "error",
  WARNING: "warning",
} as const;

export const ADMIN_ALERT_SUBJECT_TYPES = {
  TEAM: "team",
  USER: "user",
  SCHEDULED_JOB: "scheduled_job",
  SYSTEM: "system",
  INGEST_KEY: "ingest_key",
  HEARTBEAT_CHECK: "heartbeat_check",
} as const;

/** Internal: this app found the failure. External: a machine sent it with an ingest key. */
export const ADMIN_ALERT_SOURCES = {
  INTERNAL: "internal",
  EXTERNAL: "external",
} as const;

// Titles are English on purpose: the admin panel is staff tooling and is not translated.
export const ADMIN_ALERT_KINDS = {
  stripe_webhook_failed: {
    severity: ADMIN_ALERT_SEVERITIES.ERROR,
    subjectType: ADMIN_ALERT_SUBJECT_TYPES.SYSTEM,
    source: ADMIN_ALERT_SOURCES.INTERNAL,
    title: "Stripe webhook failed",
  },
  scheduled_job_failed: {
    severity: ADMIN_ALERT_SEVERITIES.ERROR,
    subjectType: ADMIN_ALERT_SUBJECT_TYPES.SCHEDULED_JOB,
    source: ADMIN_ALERT_SOURCES.INTERNAL,
    title: "Scheduled job failed",
  },
  payment_failed: {
    severity: ADMIN_ALERT_SEVERITIES.WARNING,
    subjectType: ADMIN_ALERT_SUBJECT_TYPES.TEAM,
    source: ADMIN_ALERT_SOURCES.INTERNAL,
    title: "Payment failed",
  },
  dispute_opened: {
    severity: ADMIN_ALERT_SEVERITIES.ERROR,
    subjectType: ADMIN_ALERT_SUBJECT_TYPES.TEAM,
    source: ADMIN_ALERT_SOURCES.INTERNAL,
    title: "Dispute opened",
  },
  paid_subscription_canceled: {
    severity: ADMIN_ALERT_SEVERITIES.WARNING,
    subjectType: ADMIN_ALERT_SUBJECT_TYPES.TEAM,
    source: ADMIN_ALERT_SOURCES.INTERNAL,
    title: "Paid subscription canceled",
  },
  email_send_failed: {
    severity: ADMIN_ALERT_SEVERITIES.WARNING,
    subjectType: ADMIN_ALERT_SUBJECT_TYPES.SYSTEM,
    source: ADMIN_ALERT_SOURCES.INTERNAL,
    title: "Email send failed",
  },
  // The sender picks the severity of each row. The registry value is only the fallback.
  external_alert: {
    severity: ADMIN_ALERT_SEVERITIES.WARNING,
    severityFromSender: true,
    subjectType: ADMIN_ALERT_SUBJECT_TYPES.INGEST_KEY,
    source: ADMIN_ALERT_SOURCES.EXTERNAL,
    title: "External alert",
  },
  // A key reached its cap of unread external alerts, and the ingest route refused a new one.
  external_alert_cap_reached: {
    severity: ADMIN_ALERT_SEVERITIES.WARNING,
    subjectType: ADMIN_ALERT_SUBJECT_TYPES.INGEST_KEY,
    source: ADMIN_ALERT_SOURCES.INTERNAL,
    title: "External alert cap reached",
  },
  heartbeat_missed: {
    severity: ADMIN_ALERT_SEVERITIES.ERROR,
    subjectType: ADMIN_ALERT_SUBJECT_TYPES.HEARTBEAT_CHECK,
    source: ADMIN_ALERT_SOURCES.EXTERNAL,
    title: "Heartbeat missed",
  },
  heartbeat_failed: {
    severity: ADMIN_ALERT_SEVERITIES.ERROR,
    subjectType: ADMIN_ALERT_SUBJECT_TYPES.HEARTBEAT_CHECK,
    source: ADMIN_ALERT_SOURCES.EXTERNAL,
    title: "Heartbeat failed",
  },
  heartbeat_recovered: {
    severity: ADMIN_ALERT_SEVERITIES.WARNING,
    subjectType: ADMIN_ALERT_SUBJECT_TYPES.HEARTBEAT_CHECK,
    source: ADMIN_ALERT_SOURCES.EXTERNAL,
    title: "Heartbeat recovered",
  },
} as const satisfies Record<string, AdminAlertKindDefinition>;

export const ADMIN_ALERT_SEVERITY_LABELS = {
  [ADMIN_ALERT_SEVERITIES.ERROR]: "Error",
  [ADMIN_ALERT_SEVERITIES.WARNING]: "Warning",
} as const satisfies Record<AdminAlertSeverity, string>;

/** A stored `kind` is plain text, so a row can hold a kind that a later deploy removed. */
export function isAdminAlertKind(kind: string): kind is AdminAlertKind {
  return Object.hasOwn(ADMIN_ALERT_KINDS, kind);
}

/** The source of a stored kind. A kind that the registry no longer has counts as internal. */
export function selectAdminAlertKindSource(kind: string): AdminAlertSource {
  return isAdminAlertKind(kind) ? ADMIN_ALERT_KINDS[kind].source : ADMIN_ALERT_SOURCES.INTERNAL;
}

export type AdminAlertSeverity = typeof ADMIN_ALERT_SEVERITIES[keyof typeof ADMIN_ALERT_SEVERITIES];
export type AdminAlertSubjectType =
  typeof ADMIN_ALERT_SUBJECT_TYPES[keyof typeof ADMIN_ALERT_SUBJECT_TYPES];
export type AdminAlertSource = typeof ADMIN_ALERT_SOURCES[keyof typeof ADMIN_ALERT_SOURCES];
export type AdminAlertKind = keyof typeof ADMIN_ALERT_KINDS;
/** The kinds whose caller may pass a `severity` to `recordAdminAlert`. */
export type SenderSeverityAdminAlertKind = {
  [Kind in AdminAlertKind]: typeof ADMIN_ALERT_KINDS[Kind] extends { severityFromSender: true } ? Kind : never;
}[AdminAlertKind];

/** Numbers and short codes only. Never user content, email addresses, or error text. */
export type AdminAlertDetails = Record<string, number | string>;

interface AdminAlertKindDefinition {
  severity: AdminAlertSeverity;
  /** Only `recordAdminAlert` callers of these kinds may set the severity of a row. */
  severityFromSender?: true;
  subjectType: AdminAlertSubjectType;
  source: AdminAlertSource;
  title: string;
}
