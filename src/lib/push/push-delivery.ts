import "server-only";

import { and, inArray, sql, type SQL } from "drizzle-orm";

import { getDB } from "@/db";
import { pushSubscriptionTable } from "@/db/schema";
import {
  buildWebPushRefusal,
  groupPushResults,
  WEB_PUSH_REFUSALS,
  type AlertPushPayload,
  type DeviceSendResult,
  type WebPushResult,
} from "@/lib/push/push-rules";
import { sendWebPush } from "@/lib/push/web-push";
import { chunk } from "@/utils/chunk";
import { mapInBatches } from "@/utils/map-in-batches";

// The send step of each push job: the alert push job and the comment notify job. It sends, logs
// the failures, and stores the result of each device. A test push stores its result here too.

// Sends in flight at once. Each send is one subrequest.
const PUSH_SEND_BATCH_SIZE = 10;
// The push service drops a notification that it cannot deliver in this time.
const PUSH_TTL_SECONDS = 12 * 60 * 60;
// D1 caps bound parameters at 100 per statement, and one subscription id costs one.
const SUBSCRIPTION_ID_CHUNK_SIZE = 50;

const SEND_FAILED_EVENT = "admin_alert_push_send_failed";

/** The span outcome of a job that sent: the push jobs spread these into their own outcomes. */
export const DELIVERY_OUTCOMES = {
  NO_DEVICES: "no_devices",
  OK: "ok",
  PARTIAL_FAILURE: "partial_failure",
  FAILED: "failed",
} as const;
const RESULTS_STORE_FAILED_EVENT = "admin_alert_push_results_store_failed";

/**
 * Sends each payload to its device, 10 at a time. Deletes a gone device and records each result.
 * Never rejects on a send: a failure is a result. `kind` goes only into the failure log line.
 */
export async function deliverPushes({
  targets,
  kind,
}: {
  targets: readonly PushTarget[];
  kind: string;
}): Promise<DeviceSendResult[]> {
  const sends = await mapInBatches({
    items: targets,
    batchSize: PUSH_SEND_BATCH_SIZE,
    fn: async ({ device, payload }): Promise<DeviceSendResult> => ({
      deviceId: device.id,
      result: await sendToDevice({ device, payload }),
    }),
  });

  logFailedSends({ kind, sends });
  await storePushResults({ sends, now: new Date() });

  return sends;
}

/** The outcome of the sends of one job. */
export function selectDeliveryOutcome(sends: readonly DeviceSendResult[]): DeliveryOutcome {
  const failedCount = sends.filter(({ result }) => !result.ok).length;

  if (sends.length === 0) {
    return DELIVERY_OUTCOMES.NO_DEVICES;
  }

  if (failedCount === 0) {
    return DELIVERY_OUTCOMES.OK;
  }

  return failedCount === sends.length ? DELIVERY_OUTCOMES.FAILED : DELIVERY_OUTCOMES.PARTIAL_FAILURE;
}

// A bad VAPID key throws in `sendWebPush`. A retry cannot fix it, and the email must still go out.
async function sendToDevice({
  device,
  payload,
}: {
  device: { endpoint: string; p256dh: string; auth: string };
  payload: AlertPushPayload;
}): Promise<WebPushResult> {
  return sendWebPush({ subscription: device, payload, ttlSeconds: PUSH_TTL_SECONDS })
    .catch((error: unknown) => {
      console.error(JSON.stringify({
        event: SEND_FAILED_EVENT,
        operation: "sign",
        errorName: error instanceof Error ? error.name : "unknown",
      }));

      return buildWebPushRefusal(WEB_PUSH_REFUSALS.VAPID_SIGNING_FAILED);
    });
}

// Counts, statuses, and refusals only. Never the endpoint, the keys, or the payload.
function logFailedSends({ kind, sends }: { kind: string; sends: readonly DeviceSendResult[] }): void {
  const failures = sends.flatMap(({ result }) => (result.ok ? [] : [result]));

  if (failures.length === 0) {
    return;
  }

  console.warn(JSON.stringify({
    event: SEND_FAILED_EVENT,
    provider: "web_push",
    operation: "send",
    kind,
    sent: sends.length,
    failed: failures.length,
    statuses: [...new Set(failures.map(({ status }) => status))],
    refusals: [...new Set(failures.flatMap(({ refusal }) => (refusal ? [refusal] : [])))],
  }));
}

/**
 * Deletes each gone device and records the time of each other result. Bookkeeping only: a store
 * failure is logged and never thrown. A gone device that stays is found again by the next send.
 */
export async function storePushResults({
  sends,
  now,
  onlyWhere,
}: {
  sends: readonly DeviceSendResult[];
  now: Date;
  /** An extra filter for each write, for example the owner of the device. */
  onlyWhere?: SQL;
}): Promise<void> {
  const db = getDB();
  const { succeededIds, failedIds, goneIds } = groupPushResults({ sends });
  const byChunk = (ids: readonly string[]) => chunk({ items: ids, size: SUBSCRIPTION_ID_CHUNK_SIZE });
  const byIds = (ids: readonly string[]) => and(inArray(pushSubscriptionTable.id, ids), onlyWhere);
  const [first, ...rest]: BatchStatement[] = [
    ...byChunk(goneIds).map((ids) => db.delete(pushSubscriptionTable).where(byIds(ids))),
    ...byChunk(succeededIds).map((ids) => db
      .update(pushSubscriptionTable)
      .set({ lastSuccessAt: now, consecutiveFailures: 0 })
      .where(byIds(ids))),
    ...byChunk(failedIds).map((ids) => db
      .update(pushSubscriptionTable)
      .set({ lastFailureAt: now, consecutiveFailures: sql`${pushSubscriptionTable.consecutiveFailures} + 1` })
      .where(byIds(ids))),
  ];

  if (!first) {
    return;
  }

  await db.batch([first, ...rest]).catch((error: unknown) => {
    console.error(JSON.stringify({
      event: RESULTS_STORE_FAILED_EVENT,
      provider: "d1",
      operation: "batch",
      errorName: error instanceof Error ? error.name : "unknown",
    }));
  });
}

type DeliveryOutcome = typeof DELIVERY_OUTCOMES[keyof typeof DELIVERY_OUTCOMES];
type BatchStatement = Parameters<ReturnType<typeof getDB>["batch"]>[0][number];

export interface PushTarget {
  device: { id: string; endpoint: string; p256dh: string; auth: string };
  payload: AlertPushPayload;
}
