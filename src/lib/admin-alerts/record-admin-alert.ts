import "server-only";

import { sql } from "drizzle-orm";

import { getDB } from "@/db";
import { adminAlertTable } from "@/db/schema";
import {
  ADMIN_ALERT_KINDS,
  ADMIN_ALERT_SEVERITIES,
  type AdminAlertDetails,
  type AdminAlertKind,
  type AdminAlertSeverity,
  type AdminAlertSubjectType,
} from "@/lib/admin-alerts/alert-kinds";
import {
  ADMIN_ALERT_LOG_EVENT,
  boundAlertDetails,
  buildAdminAlertLogLine,
  buildAlertDedupeKey,
  type AdminAlertDedupeWindow,
} from "@/lib/admin-alerts/alert-rules";
import { runInBackground } from "@/utils/run-in-background";
import { withSpan } from "@/utils/trace";

const SPAN_NAME = "app.admin_alert.record";
const KIND_ATTRIBUTE = "app.admin_alert.kind";
const OUTCOME_ATTRIBUTE = "app.admin_alert.outcome";
const STORE_FAILED_EVENT = "admin_alert_store_failed";
/** The message of the error that `recordAdminAlertOrThrow` throws. Fixed: the store failure is already logged. */
export const STORE_FAILED_MESSAGE = "Admin alert store failed";

const RECORD_OUTCOME = {
  OK: "ok",
  UPSTREAM_ERROR: "upstream_error",
} as const;

/**
 * Logs one line, then upserts the row on its dedupe key: a repeat adds 1 to `count` and reopens it.
 * Never rejects. Resolves false when D1 did not store the row. In a request, pass the promise to
 * `runInBackground` (src/utils/run-in-background.ts), unless the caller must retry a failed store.
 */
export async function recordAdminAlert({
  kind,
  subjectId,
  occurrenceId,
  teamId = null,
  details,
  dedupeWindow,
  now = new Date(),
}: RecordAdminAlertParams): Promise<boolean> {
  const { severity, subjectType } = ADMIN_ALERT_KINDS[kind];
  const boundedDetails = boundAlertDetails(details);
  const logLine = buildAdminAlertLogLine({
    kind,
    severity,
    subjectType,
    subjectId,
    teamId,
    details: boundedDetails,
  });

  // The log comes first, so `cf o11y telemetry query` finds every alert even when D1 fails.
  if (severity === ADMIN_ALERT_SEVERITIES.ERROR) {
    console.error(logLine);
  } else {
    console.warn(logLine);
  }

  return withSpan({
    name: SPAN_NAME,
    run: async (span) => {
      span.setAttribute(KIND_ATTRIBUTE, kind);

      try {
        await upsertAdminAlert({
          kind,
          severity,
          subjectType,
          subjectId,
          teamId,
          details: boundedDetails,
          dedupeKey: buildAlertDedupeKey({ kind, subjectId, occurrenceId, window: dedupeWindow, now }),
          now,
        });
        span.setAttribute(OUTCOME_ATTRIBUTE, RECORD_OUTCOME.OK);

        return true;
      } catch (error) {
        const errorName = error instanceof Error ? error.name : "unknown";

        span.setAttribute(OUTCOME_ATTRIBUTE, RECORD_OUTCOME.UPSTREAM_ERROR);
        // D1 error text can quote bound values, so the span and the log get a fixed message.
        span.recordException({ name: errorName, message: STORE_FAILED_MESSAGE });
        console.error(JSON.stringify({
          event: STORE_FAILED_EVENT,
          provider: "d1",
          operation: "upsert",
          outcome: RECORD_OUTCOME.UPSTREAM_ERROR,
          kind,
          errorName,
        }));

        return false;
      }
    },
  });
}

/**
 * Records the alert and throws when D1 did not store it, so the sender (a queue or a Stripe
 * webhook) retries. Use it when the alert is the last effect of the event.
 */
export async function recordAdminAlertOrThrow(params: RecordAdminAlertParams): Promise<void> {
  if (!(await recordAdminAlert(params))) {
    throw new Error(STORE_FAILED_MESSAGE);
  }
}

/** Records the alert after the response, so a request does not wait for the D1 write. */
export function recordAdminAlertInBackground(params: RecordAdminAlertParams): void {
  runInBackground({ operation: ADMIN_ALERT_LOG_EVENT, promise: recordAdminAlert(params) });
}

async function upsertAdminAlert({
  kind,
  severity,
  subjectType,
  subjectId,
  teamId,
  details,
  dedupeKey,
  now,
}: {
  kind: AdminAlertKind;
  severity: AdminAlertSeverity;
  subjectType: AdminAlertSubjectType;
  subjectId: string | null;
  teamId: string | null;
  details: AdminAlertDetails | null;
  dedupeKey: string;
  now: Date;
}): Promise<void> {
  await getDB()
    .insert(adminAlertTable)
    .values({
      kind,
      severity,
      dedupeKey,
      subjectType,
      subjectId,
      teamId,
      count: 1,
      firstSeenAt: now,
      lastSeenAt: now,
      details,
    })
    .onConflictDoUpdate({
      target: adminAlertTable.dedupeKey,
      set: {
        count: sql`${adminAlertTable.count} + 1`,
        lastSeenAt: now,
        readAt: null,
        readByUserId: null,
        teamId: sql`coalesce(excluded.${sql.identifier("teamId")}, ${adminAlertTable.teamId})`,
        // The details describe the last occurrence. A repeat without details keeps the stored ones.
        details: sql`coalesce(excluded.${sql.identifier("details")}, ${adminAlertTable.details})`,
        updatedAt: now,
      },
    });
}

export interface RecordAdminAlertParams {
  kind: AdminAlertKind;
  /** The id of the subject that the kind declares, or null when the subject has no id. Only for the link. */
  subjectId: string | null;
  /** The id of the incident, such as a dispute id. Two incidents of one subject then get two rows. */
  occurrenceId?: string;
  teamId?: string | null;
  /** Numbers and short codes only. Never user content, email addresses, or error text. */
  details?: AdminAlertDetails;
  dedupeWindow?: AdminAlertDedupeWindow;
  now?: Date;
}
