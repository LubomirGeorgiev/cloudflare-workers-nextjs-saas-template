// The one registry of admin alert kinds. To add a kind, add one entry here and call
// `recordAdminAlert` next to the log line of the failure (docs/admin-alerts.md).

export const ADMIN_ALERT_SEVERITIES = {
  ERROR: "error",
  WARNING: "warning",
} as const;

export const ADMIN_ALERT_SUBJECT_TYPES = {
  TEAM: "team",
  USER: "user",
  SCHEDULED_JOB: "scheduled_job",
  SYSTEM: "system",
} as const;

// Titles are English on purpose: the admin panel is staff tooling and is not translated.
export const ADMIN_ALERT_KINDS = {
  stripe_webhook_failed: {
    severity: ADMIN_ALERT_SEVERITIES.ERROR,
    subjectType: ADMIN_ALERT_SUBJECT_TYPES.SYSTEM,
    title: "Stripe webhook failed",
  },
  scheduled_job_failed: {
    severity: ADMIN_ALERT_SEVERITIES.ERROR,
    subjectType: ADMIN_ALERT_SUBJECT_TYPES.SCHEDULED_JOB,
    title: "Scheduled job failed",
  },
  payment_failed: {
    severity: ADMIN_ALERT_SEVERITIES.WARNING,
    subjectType: ADMIN_ALERT_SUBJECT_TYPES.TEAM,
    title: "Payment failed",
  },
  dispute_opened: {
    severity: ADMIN_ALERT_SEVERITIES.ERROR,
    subjectType: ADMIN_ALERT_SUBJECT_TYPES.TEAM,
    title: "Dispute opened",
  },
  paid_subscription_canceled: {
    severity: ADMIN_ALERT_SEVERITIES.WARNING,
    subjectType: ADMIN_ALERT_SUBJECT_TYPES.TEAM,
    title: "Paid subscription canceled",
  },
  email_send_failed: {
    severity: ADMIN_ALERT_SEVERITIES.WARNING,
    subjectType: ADMIN_ALERT_SUBJECT_TYPES.SYSTEM,
    title: "Email send failed",
  },
} as const satisfies Record<string, AdminAlertKindDefinition>;

export type AdminAlertSeverity = typeof ADMIN_ALERT_SEVERITIES[keyof typeof ADMIN_ALERT_SEVERITIES];
export type AdminAlertSubjectType =
  typeof ADMIN_ALERT_SUBJECT_TYPES[keyof typeof ADMIN_ALERT_SUBJECT_TYPES];
export type AdminAlertKind = keyof typeof ADMIN_ALERT_KINDS;

/** Numbers and short codes only. Never user content, email addresses, or error text. */
export type AdminAlertDetails = Record<string, number | string>;

interface AdminAlertKindDefinition {
  severity: AdminAlertSeverity;
  subjectType: AdminAlertSubjectType;
  title: string;
}
