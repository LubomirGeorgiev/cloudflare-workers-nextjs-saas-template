import "server-only";

import { sql } from "drizzle-orm";

import { adminAlertTable } from "@/db/schema";
import {
  EXTERNAL_ALERT_UNREAD_CAP_PER_KEY,
  selectExternalAlert,
  selectExternalAlertCapAlert,
} from "@/lib/admin-alerts/external-alert-rules";
import {
  RECORD_ADMIN_ALERT_RESULTS,
  recordAdminAlertInBackground,
  recordAdminAlertOrThrow,
  type AdminAlertInsertGuard,
} from "@/lib/admin-alerts/record-admin-alert";

// The ingest route service. The rules are in `external-alert-rules.ts`.

export const INGEST_EXTERNAL_ALERT_RESULTS = {
  RECORDED: "recorded",
  CAP_REACHED: "cap_reached",
} as const;

/**
 * Records one alert from an ingest key, or refuses it when the key has too many unread alerts. A
 * failed D1 write throws, so the route answers 500 and the sender retries.
 */
export async function ingestExternalAlert({
  keyId,
  body,
  now = new Date(),
}: Parameters<typeof selectExternalAlert>[0] & { now?: Date }): Promise<IngestExternalAlertResult> {
  const alert = selectExternalAlert({ keyId, body });
  const result = await recordAdminAlertOrThrow({ ...alert, now, insertGuard: withinUnreadCap({ keyId, kind: alert.kind }) });

  if (result === RECORD_ADMIN_ALERT_RESULTS.REFUSED) {
    recordAdminAlertInBackground(selectExternalAlertCapAlert({ keyId }));

    return INGEST_EXTERNAL_ALERT_RESULTS.CAP_REACHED;
  }

  return INGEST_EXTERNAL_ALERT_RESULTS.RECORDED;
}

/**
 * The cap as a condition of the insert itself, so two requests cannot both take the last free slot.
 * A repeat of an unread row of the key passes: it adds to the count of that row and opens no new one.
 */
function withinUnreadCap({ keyId, kind }: { keyId: string; kind: string }): AdminAlertInsertGuard {
  return (dedupeKey) => sql`(
    (select count(*) from ${adminAlertTable}
      where ${adminAlertTable.kind} = ${kind}
        and ${adminAlertTable.subjectId} = ${keyId}
        and ${adminAlertTable.readAt} is null) < ${EXTERNAL_ALERT_UNREAD_CAP_PER_KEY}
    or exists (select 1 from ${adminAlertTable}
      where ${adminAlertTable.dedupeKey} = ${dedupeKey}
        and ${adminAlertTable.readAt} is null)
  )`;
}

type IngestExternalAlertResult =
  typeof INGEST_EXTERNAL_ALERT_RESULTS[keyof typeof INGEST_EXTERNAL_ALERT_RESULTS];
