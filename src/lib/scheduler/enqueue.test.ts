import { afterEach, describe, expect, test, vi } from "vitest";

import { collectionSlugs } from "@/../cms.config";
import { CMS_ENTRY_CHANGES, CMS_INVALIDATION_SCOPES } from "@/lib/cms/cms-invalidation-scopes";
import { ADMIN_ALERT_COMMENT_EVENTS } from "@/lib/admin-alerts/alert-comment-rules";
import {
  adminAlertCommentNotifyJobPayloadSchema,
  CMS_REPURGE_ENTRIES_PER_MESSAGE,
  CMS_REPURGE_PATHNAME_MAX_LENGTH,
  CMS_REPURGE_PATHNAMES_PER_MESSAGE,
  cmsRepurgeJobPayloadSchema,
  EMAIL_TEMPLATE_TYPES,
  SCHEDULED_JOB_TYPES,
} from "@/lib/scheduler/jobs";
import { v } from "@/lib/validation";

const { sendBatchMock, sendMock, scheduleJobMock } = vi.hoisted(() => ({
  sendBatchMock: vi.fn(async (__messages: Array<{ body: { payload: unknown } }>) => undefined),
  sendMock: vi.fn(async (__message: { type: string; payload: unknown }) => undefined),
  scheduleJobMock: vi.fn(async () => "queued" as const),
}));

vi.mock("server-only", () => ({}));

vi.mock("cloudflare:workers", () => ({
  env: { SCHEDULER_QUEUE: { send: sendMock, sendBatch: sendBatchMock } },
}));

vi.mock("@/lib/scheduler/scheduler", () => ({ scheduleJob: scheduleJobMock }));

const {
  QUEUE_MESSAGES_PER_SEND,
  enqueueAdminAlertCommentNotify,
  enqueueAdminAlertPushes,
  enqueueBillingCancelSubscription,
  enqueueCmsRepurge,
  enqueueEmailSends,
  enqueueEuWithdrawalResume,
} = await import("./enqueue");

function sentPayloads() {
  return sendBatchMock.mock.calls.flatMap(([messages]) => messages.map(({ body }) => body.payload));
}

function sentBodies() {
  return sendBatchMock.mock.calls.flatMap(([messages]) => messages.map(({ body }) => body));
}

describe("enqueueBillingCancelSubscription", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  // A lost retry keeps charging a banned user, so the job must survive a failed queue send.
  test("schedules a durable job, one per subscription", async () => {
    await enqueueBillingCancelSubscription({ teamId: "team_1", subscriptionId: "sub_1" });

    expect(scheduleJobMock).toHaveBeenCalledWith(expect.objectContaining({
      type: SCHEDULED_JOB_TYPES.BILLING_CANCEL_SUBSCRIPTION,
      dedupeKey: expect.stringContaining("sub_1"),
      payload: { teamId: "team_1", subscriptionId: "sub_1" },
      durable: true,
    }));
  });
});

describe("enqueueEuWithdrawalResume", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  // The withdrawal is recorded on Stripe, and nothing else finishes its refund.
  test("schedules a durable job at the given time", async () => {
    const runAt = new Date("2026-03-04T10:00:00.000Z");

    await enqueueEuWithdrawalResume({ teamId: "team_1", subscriptionId: "sub_1", runAt });

    expect(scheduleJobMock).toHaveBeenCalledWith(expect.objectContaining({
      type: SCHEDULED_JOB_TYPES.BILLING_EU_WITHDRAWAL_RESUME,
      dedupeKey: expect.stringContaining("sub_1"),
      payload: { teamId: "team_1", subscriptionId: "sub_1" },
      runAt,
      durable: true,
    }));
  });

  // Two overlapping withdrawals in a queue outage: the second save must not replace the first job,
  // which may be the one that `eu_resume_at` names.
  test("gives each run time of one subscription its own job key", async () => {
    const first = new Date("2026-03-04T10:00:00.000Z");
    const second = new Date("2026-03-04T10:00:05.000Z");

    await enqueueEuWithdrawalResume({ teamId: "team_1", subscriptionId: "sub_1", runAt: first });
    await enqueueEuWithdrawalResume({ teamId: "team_1", subscriptionId: "sub_1", runAt: second });

    const keys = scheduleJobMock.mock.calls.map((call) => (call as unknown as [{ dedupeKey: string }])[0].dedupeKey);
    expect(new Set(keys).size).toBe(2);
  });
});

describe("enqueueCmsRepurge", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  test("splits entries and pages into valid messages, with the scopes on the first one", async () => {
    const entries = Array.from({ length: CMS_REPURGE_ENTRIES_PER_MESSAGE + 1 }, (__, index) => ({
      collection: collectionSlugs[0],
      slug: `entry-${index}`,
    }));
    const knownPagePathnames = Array.from(
      { length: CMS_REPURGE_PATHNAMES_PER_MESSAGE + 1 },
      (__, index) => `/page-${index}`,
    );

    await enqueueCmsRepurge({
      entries,
      entryChange: CMS_ENTRY_CHANGES.TAGS,
      knownPagePathnames,
      navigationKeys: [],
      scopes: [CMS_INVALIDATION_SCOPES.TAG_CATALOG],
      delaySeconds: 1,
    });

    const payloads = sentPayloads().map((payload) => v.parse(cmsRepurgeJobPayloadSchema, payload));

    expect(payloads).toHaveLength(2);
    expect(payloads[0]?.scopes).toEqual([CMS_INVALIDATION_SCOPES.TAG_CATALOG]);
    expect(payloads.slice(1).every(({ scopes }) => scopes.length === 0)).toBe(true);
    expect(payloads.flatMap((payload) => payload.entries)).toEqual(entries);
    expect(payloads.flatMap((payload) => payload.knownPagePathnames)).toEqual(knownPagePathnames);
    // Every message with entries says what changed in them.
    for (const payload of payloads.filter(({ entries: part }) => part.length > 0)) {
      expect(payload.entryChange).toBe(CMS_ENTRY_CHANGES.TAGS);
    }
  });

  // A full repurge message is near 70 KB, and one `sendBatch` takes at most 256 KB.
  test("sends at most three delayed messages in one batch", async () => {
    const messageCount = 4;
    const entries = Array.from({ length: CMS_REPURGE_ENTRIES_PER_MESSAGE * messageCount }, (__, index) => ({
      collection: collectionSlugs[0],
      slug: `entry-${index}`,
    }));

    await enqueueCmsRepurge({
      entries,
      entryChange: CMS_ENTRY_CHANGES.CONTENT,
      knownPagePathnames: [],
      navigationKeys: [],
      scopes: [],
      delaySeconds: 7,
    });

    const batches = sendBatchMock.mock.calls.map(([messages]) => messages as Array<{ delaySeconds?: number }>);
    expect(batches.map((batch) => batch.length)).toEqual([3, 1]);
    expect(batches.flat().every(({ delaySeconds }) => delaySeconds === 7)).toBe(true);
  });

  test("drops a page path too long for a message, and still sends the rest", async () => {
    await enqueueCmsRepurge({
      entries: [],
      entryChange: CMS_ENTRY_CHANGES.CONTENT,
      knownPagePathnames: [`/${"a".repeat(CMS_REPURGE_PATHNAME_MAX_LENGTH)}`, "/kept"],
      navigationKeys: [],
      scopes: [],
      delaySeconds: 1,
    });

    const payloads = sentPayloads().map((payload) => v.parse(cmsRepurgeJobPayloadSchema, payload));

    expect(payloads.flatMap((payload) => payload.knownPagePathnames)).toEqual(["/kept"]);
  });
});

describe("enqueueAdminAlertPushes", () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  test("sends one push job for each alert, in batches the queue accepts", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T10:00:00.900Z"));
    const alertIds = Array.from({ length: QUEUE_MESSAGES_PER_SEND + 1 }, (_, index) => `aal_${index}`);

    await enqueueAdminAlertPushes({ alertIds });

    expect(sendBatchMock).toHaveBeenCalledTimes(2);
    expect(sendBatchMock.mock.calls.every(([messages]) => messages.length <= QUEUE_MESSAGES_PER_SEND)).toBe(true);
    // The delivery version is the enqueue time in whole seconds, the unit of `pushedAt`.
    const deliveryVersion = Math.floor(Date.now() / 1000);
    expect(sentPayloads()).toEqual(alertIds.map((alertId) => ({ alertId, deliveryVersion })));
    expect(sendBatchMock.mock.calls[0]?.[0]?.[0]?.body).toMatchObject({ type: SCHEDULED_JOB_TYPES.ADMIN_ALERT_PUSH });
  });

  test("sends nothing for no alerts", async () => {
    await enqueueAdminAlertPushes({ alertIds: [] });

    expect(sendBatchMock).not.toHaveBeenCalled();
  });
});

describe("enqueueAdminAlertCommentNotify", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  // The consumer parses the payload with this schema, so the message must pass it.
  test("sends one job with ids only and a whole-second delivery version", async () => {
    await enqueueAdminAlertCommentNotify({
      commentId: "aac_1",
      event: ADMIN_ALERT_COMMENT_EVENTS.EDITED,
      addedMentionIds: ["usr_1"],
    });

    const message = sendMock.mock.calls[0]?.[0];
    expect(message?.type).toBe(SCHEDULED_JOB_TYPES.ADMIN_ALERT_COMMENT_NOTIFY);
    const payload = v.parse(adminAlertCommentNotifyJobPayloadSchema, message?.payload);
    expect(payload).toMatchObject({ commentId: "aac_1", event: ADMIN_ALERT_COMMENT_EVENTS.EDITED, addedMentionIds: ["usr_1"] });
    expect(Number.isInteger(payload.deliveryVersion)).toBe(true);
  });
});

describe("enqueueEmailSends", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  test("sends one email job for each email with its dedupe key, in batches the queue accepts", async () => {
    const emails = Array.from({ length: QUEUE_MESSAGES_PER_SEND + 1 }, (_, index) => ({
      payload: {
        userId: `usr_${index}`,
        template: EMAIL_TEMPLATE_TYPES.ADMIN_ALERT,
        data: { alertId: "aal_1", title: "Alert", summary: "Error · Alert" },
      },
      dedupeKey: `admin-alert:aal_1:1:usr_${index}`,
    }));

    await enqueueEmailSends({ emails });

    expect(sendBatchMock).toHaveBeenCalledTimes(2);
    expect(sentPayloads()).toEqual(emails.map(({ payload }) => payload));
    expect(sentBodies().map((body) => (body as { dedupeKey?: string }).dedupeKey))
      .toEqual(emails.map(({ dedupeKey }) => dedupeKey));
    expect(sendBatchMock.mock.calls[0]?.[0]?.[0]?.body).toMatchObject({ type: SCHEDULED_JOB_TYPES.EMAIL_SEND });
  });

  test("sends an email with no dedupe key and no key field", async () => {
    await enqueueEmailSends({
      emails: [{
        payload: {
          to: "user@example.com",
          template: EMAIL_TEMPLATE_TYPES.PASSWORD_RESET,
          locale: "en",
          data: { resetToken: "token", username: "user" },
        },
      }],
    });

    expect(sentBodies()[0]).not.toHaveProperty("dedupeKey");
  });

  test("sends nothing for no emails", async () => {
    await enqueueEmailSends({ emails: [] });

    expect(sendBatchMock).not.toHaveBeenCalled();
  });
});
