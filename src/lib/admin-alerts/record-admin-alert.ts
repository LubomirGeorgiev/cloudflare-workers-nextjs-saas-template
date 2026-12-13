import "server-only";

import { eq, getTableColumns, is, SQL, sql } from "drizzle-orm";

import { getDB } from "@/db";
import { adminAlertTable } from "@/db/schema";
import {
  ADMIN_ALERT_KINDS,
  ADMIN_ALERT_SEVERITIES,
  type AdminAlertDetails,
  type AdminAlertKind,
  type AdminAlertSeverity,
  type AdminAlertSubjectType,
  type SenderSeverityAdminAlertKind,
} from "@/lib/admin-alerts/alert-kinds";
import {
  ADMIN_ALERT_LOG_EVENT,
  boundAlertDetails,
  buildAdminAlertLogLine,
  buildAlertDedupeKey,
  selectAlertSeverity,
  type AdminAlertDedupeWindow,
} from "@/lib/admin-alerts/alert-rules";
import { runInBackground } from "@/utils/run-in-background";
import { withSpan } from "@/utils/trace";

const SPAN_NAME = "app.admin_alert.record";
const KIND_ATTRIBUTE = "app.admin_alert.kind";
const OUTCOME_ATTRIBUTE = "app.admin_alert.outcome";
const STORE_FAILED_EVENT = "admin_alert_store_failed";
const PUSH_ENQUEUE_FAILED_EVENT = "admin_alert_push_enqueue_failed";
/** The message of the error that `recordAdminAlertOrThrow` throws. Fixed: the store failure is already logged. */
export const STORE_FAILED_MESSAGE = "Admin alert store failed";

const RECORD_OUTCOME = {
  OK: "ok",
  REFUSED: "refused",
  UPSTREAM_ERROR: "upstream_error",
} as const;

/** The result of `recordAdminAlertOrThrow`. `refused` = the insert guard stopped a new row. */
export const RECORD_ADMIN_ALERT_RESULTS = {
  STORED: "stored",
  REFUSED: "refused",
} as const;

const STORE_FAILED = "store_failed";

/**
 * Logs one line, then upserts the row on its dedupe key: a repeat adds 1 to `count` and reopens it.
 * Only a new row or a reopen enqueues one Web Push job. Never rejects. Resolves false when D1 did
 * not store the row. In a request, pass the promise to `runInBackground`
 * (src/utils/run-in-background.ts), unless the caller must retry a failed store.
 */
export async function recordAdminAlert(params: RecordAdminAlertParams): Promise<boolean> {
  return (await storeAdminAlert(params)) === RECORD_ADMIN_ALERT_RESULTS.STORED;
}

/**
 * Records the alert and throws when D1 did not store it, so the sender (a queue, a Stripe webhook,
 * or an ingest client) retries. Use it when the alert is the last effect of the event. With an
 * `insertGuard`, resolves `refused` when the guard stopped the write: that is no store failure.
 */
export async function recordAdminAlertOrThrow(
  params: RecordAdminAlertParams & { insertGuard?: AdminAlertInsertGuard },
): Promise<RecordAdminAlertResult> {
  const result = await storeAdminAlert(params);

  if (result === STORE_FAILED) {
    throw new Error(STORE_FAILED_MESSAGE);
  }

  return result;
}

/** Records the alert after the response, so a request does not wait for the D1 write. */
export function recordAdminAlertInBackground(params: RecordAdminAlertParams): void {
  runInBackground({ operation: ADMIN_ALERT_LOG_EVENT, promise: recordAdminAlert(params) });
}

async function storeAdminAlert({
  kind,
  severity: senderSeverity,
  subjectId,
  occurrenceId,
  teamId = null,
  details,
  dedupeWindow,
  now = new Date(),
  insertGuard,
}: RecordAdminAlertParams & { insertGuard?: AdminAlertInsertGuard }): Promise<StoreResult> {
  const { subjectType } = ADMIN_ALERT_KINDS[kind];
  const severity = selectAlertSeverity({ kind, severity: senderSeverity });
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
    run: async (span): Promise<StoreResult> => {
      span.setAttribute(KIND_ATTRIBUTE, kind);

      let stored: StoredAdminAlert | undefined;

      try {
        stored = await upsertAdminAlert({
          row: {
            kind,
            severity,
            subjectType,
            subjectId,
            teamId,
            details: boundedDetails,
            dedupeKey: buildAlertDedupeKey({ kind, subjectId, occurrenceId, window: dedupeWindow, now }),
          },
          insertGuard,
          now,
        });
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

        return STORE_FAILED;
      }

      // Only an insert guard makes the upsert return no row: the guard stopped a new row.
      if (!stored) {
        span.setAttribute(OUTCOME_ATTRIBUTE, RECORD_OUTCOME.REFUSED);
        return RECORD_ADMIN_ALERT_RESULTS.REFUSED;
      }

      span.setAttribute(OUTCOME_ATTRIBUTE, RECORD_OUTCOME.OK);

      // An unread repeat enqueues nothing: the job of its occurrence, or the push sweep, covers it.
      if (stored.startsDelivery) {
        await enqueueAlertPush({ alertId: stored.id, kind });
      }

      return RECORD_ADMIN_ALERT_RESULTS.STORED;
    },
  });
}

// A post-commit effect: the row is stored, so a failed send must not fail the record. The push
// sweep in `handleSchedulerCron` sends the job again later. The import is lazy: a new delivery is
// rare, so a caller on a hot path does not load the queue graph (docs/worker-hot-path-and-bundle-size.md).
async function enqueueAlertPush({ alertId, kind }: { alertId: string; kind: AdminAlertKind }): Promise<void> {
  try {
    const { enqueueAdminAlertPushes } = await import("@/lib/scheduler/enqueue");

    await enqueueAdminAlertPushes({ alertIds: [alertId] });
  } catch (error) {
    console.error(JSON.stringify({
      event: PUSH_ENQUEUE_FAILED_EVENT,
      provider: "queue",
      operation: "send",
      kind,
      errorName: error instanceof Error ? error.name : "unknown",
    }));
  }
}

async function upsertAdminAlert({
  row,
  insertGuard,
  now,
}: {
  row: {
    kind: AdminAlertKind;
    severity: AdminAlertSeverity;
    subjectType: AdminAlertSubjectType;
    subjectId: string | null;
    teamId: string | null;
    details: AdminAlertDetails | null;
    dedupeKey: string;
  };
  insertGuard: AdminAlertInsertGuard | undefined;
  now: Date;
}): Promise<StoredAdminAlert | undefined> {
  const db = getDB();
  const values = { ...row, count: 1, firstSeenAt: now, lastSeenAt: now };
  const insert = db.insert(adminAlertTable);
  // One batch, so the read of the row before the write sees the row that the write changes.
  const [before, [stored]] = await db.batch([
    db.select({ readAt: adminAlertTable.readAt }).from(adminAlertTable).where(eq(adminAlertTable.dedupeKey, row.dedupeKey)),
    (insertGuard ? insert.select(selectGuardedRow({ values, guard: insertGuard(row.dedupeKey) })) : insert.values(values))
      .onConflictDoUpdate({
        target: adminAlertTable.dedupeKey,
        set: {
          count: sql`${adminAlertTable.count} + 1`,
          lastSeenAt: now,
          // The last occurrence sets the severity. It changes only for a kind whose sender picks it.
          severity: row.severity,
          // Reads the row before this update: a reopen (`startsDelivery`) needs a push, and an
          // unread repeat keeps the value.
          pushedAt: sql`CASE WHEN ${adminAlertTable.readAt} IS NOT NULL THEN NULL ELSE ${adminAlertTable.pushedAt} END`,
          readAt: null,
          readByUserId: null,
          teamId: sql`coalesce(excluded.${sql.identifier("teamId")}, ${adminAlertTable.teamId})`,
          // The details describe the last occurrence. A repeat without details keeps the stored ones.
          details: sql`coalesce(excluded.${sql.identifier("details")}, ${adminAlertTable.details})`,
          updatedAt: now,
        },
      })
      .returning({ id: adminAlertTable.id }),
  ]);

  return stored ? { id: stored.id, startsDelivery: startsDelivery(before[0]) } : undefined;
}

/**
 * `SELECT <row> WHERE <guard>` for `INSERT ... SELECT`: a false guard inserts and updates nothing.
 * An insert from a select skips the `$defaultFn`s of the schema, so this runs them the way a plain
 * insert does. The values follow the column order of the table, as Drizzle lists the columns.
 */
function selectGuardedRow({ values, guard }: { values: Record<string, unknown>; guard: SQL }): SQL {
  // Drizzle leaves out a generated column, so this does the same.
  const columns = Object.entries(getTableColumns(adminAlertTable))
    .filter(([, column]) => column.generated === undefined || column.generated.type === "byDefault");
  const selected = columns.map(([key, column]) => {
    const value = values[key] ?? column.defaultFn?.() ?? column.onUpdateFn?.() ?? null;

    if (is(value, SQL)) {
      return value;
    }

    return value === null ? sql`null` : sql.param(value, column);
  });

  return sql`select ${sql.join(selected, sql`, `)} where ${guard}`;
}

/** A new row or a reopen of a read row starts a new delivery. The `pushedAt` CASE above is its SQL form. */
function startsDelivery(before: { readAt: Date | null } | undefined): boolean {
  return before === undefined || before.readAt !== null;
}

/** Only a kind marked `severityFromSender` takes a `severity`. Every other kind uses its registry value. */
export type RecordAdminAlertParams = RecordAdminAlertCommonParams & (
  | { kind: SenderSeverityAdminAlertKind; severity?: AdminAlertSeverity }
  | { kind: Exclude<AdminAlertKind, SenderSeverityAdminAlertKind>; severity?: never }
);

/**
 * A condition on the insert of a new row, such as a cap. It gets the dedupe key, so it can let a
 * repeat of an existing row pass. A false guard writes nothing, also no repeat.
 */
export type AdminAlertInsertGuard = (dedupeKey: string) => SQL;

type RecordAdminAlertResult = typeof RECORD_ADMIN_ALERT_RESULTS[keyof typeof RECORD_ADMIN_ALERT_RESULTS];

type StoreResult = RecordAdminAlertResult | typeof STORE_FAILED;

interface StoredAdminAlert {
  id: string;
  startsDelivery: boolean;
}

interface RecordAdminAlertCommonParams {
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
