// The branches of "Send test" and the settings page facts that need no database. The SQL rules
// (endpoint move, cap, ownership, demotion) are in tests/integration/push-subscriptions.test.ts.

import { beforeEach, describe, expect, test, vi } from "vitest";

const { dbMock, isWebPushConfiguredMock, selectRowsMock, sendWebPushMock, storePushResultsMock } = vi.hoisted(() => {
  const selectRowsMock = vi.fn();

  return {
    dbMock: { select: vi.fn(() => ({ from: () => ({ where: selectRowsMock }) })) },
    isWebPushConfiguredMock: vi.fn(),
    selectRowsMock,
    sendWebPushMock: vi.fn(),
    storePushResultsMock: vi.fn(async () => undefined),
  };
});

vi.mock("server-only", () => ({}));
vi.mock("@/db", () => ({ getDB: () => dbMock }));
vi.mock("@/utils/auth", () => ({ requireAdmin: async () => ({ userId: "usr_admin" }) }));
vi.mock("@/lib/push/push-delivery", () => ({ storePushResults: storePushResultsMock }));
vi.mock("@/lib/push/web-push", () => ({
  isWebPushConfigured: isWebPushConfiguredMock,
  listMissingWebPushEnvVars: () => ["VAPID_PUBLIC_KEY"],
  sendWebPush: sendWebPushMock,
}));

const { ADMIN_ALERTS_PATH, ADMIN_NOTIFICATIONS_PATH } = await import("@/constants");
const { ADMIN_ALERT_KINDS, ADMIN_ALERT_SEVERITY_LABELS } = await import("@/lib/admin-alerts/alert-kinds");
const { PUSH_SEVERITY_LEVELS } = await import("@/lib/push/push-rules");
const { buildTestPushPayload, sendTestPush, toEditablePushSettings } = await import(
  "@/lib/push/push-subscriptions"
);

const SUBSCRIPTION = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", p256dh: "key", auth: "secret" };
const SUBSCRIPTION_ID = "psub_1";

beforeEach(() => {
  vi.clearAllMocks();
  isWebPushConfiguredMock.mockReturnValue(true);
  selectRowsMock.mockResolvedValue([SUBSCRIPTION]);
  sendWebPushMock.mockResolvedValue({ ok: true });
});

describe("sendTestPush", () => {
  test("sends the test payload to the stored keys of the device", async () => {
    await sendTestPush({ subscriptionId: SUBSCRIPTION_ID });

    expect(sendWebPushMock).toHaveBeenCalledWith(expect.objectContaining({
      subscription: SUBSCRIPTION,
      payload: buildTestPushPayload({ subscriptionId: SUBSCRIPTION_ID }),
    }));
    // The time of the accepted push shows on the device card.
    // The owner filter keeps a device that another admin saved during the send.
    expect(storePushResultsMock).toHaveBeenCalledWith({
      sends: [{ deviceId: SUBSCRIPTION_ID, result: { ok: true } }],
      now: expect.any(Date),
      onlyWhere: expect.anything(),
    });
  });

  test("says so and sends nothing when push is not set up", async () => {
    isWebPushConfiguredMock.mockReturnValue(false);

    await expect(sendTestPush({ subscriptionId: SUBSCRIPTION_ID })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(selectRowsMock).not.toHaveBeenCalled();
    expect(sendWebPushMock).not.toHaveBeenCalled();
  });

  test("a device of another admin, or no device, is not found", async () => {
    selectRowsMock.mockResolvedValue([]);

    await expect(sendTestPush({ subscriptionId: SUBSCRIPTION_ID })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(sendWebPushMock).not.toHaveBeenCalled();
    expect(storePushResultsMock).not.toHaveBeenCalled();
  });

  test("a device that the push service no longer knows is removed", async () => {
    sendWebPushMock.mockResolvedValue({ ok: false, gone: true, status: 410 });

    await expect(sendTestPush({ subscriptionId: SUBSCRIPTION_ID })).rejects.toMatchObject({ code: "NOT_FOUND" });
    // The shared result store deletes a gone device.
    expect(storePushResultsMock).toHaveBeenCalledWith(expect.objectContaining({
      sends: [{ deviceId: SUBSCRIPTION_ID, result: { ok: false, gone: true, status: 410 } }],
    }));
  });

  test("another refusal keeps the device and reports the status", async () => {
    sendWebPushMock.mockResolvedValue({ ok: false, gone: false, status: 429 });

    await expect(sendTestPush({ subscriptionId: SUBSCRIPTION_ID })).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      message: expect.stringContaining("429"),
    });
    // Stored as a failure: the device stays, with the time of the failure.
    expect(storePushResultsMock).toHaveBeenCalledWith(expect.objectContaining({
      sends: [{ deviceId: SUBSCRIPTION_ID, result: { ok: false, gone: false, status: 429 } }],
    }));
  });
});

describe("buildTestPushPayload", () => {
  test("opens the settings page, and its tag cannot replace an alert", () => {
    const payload = buildTestPushPayload({ subscriptionId: SUBSCRIPTION_ID });

    expect(payload.url).toBe(ADMIN_NOTIFICATIONS_PATH);
    expect(payload.url).not.toBe(ADMIN_ALERTS_PATH);
    expect(payload.tag).toContain(SUBSCRIPTION_ID);
    expect(payload.tag.startsWith("aal_")).toBe(false);
  });

  // The test payload is its own text, not an alert payload with the text replaced.
  test("holds no alert text", () => {
    const payload = buildTestPushPayload({ subscriptionId: SUBSCRIPTION_ID });

    expect(payload.body).not.toContain(ADMIN_ALERT_SEVERITY_LABELS[payload.severity]);
    expect(Object.keys(payload).sort()).toEqual(["body", "severity", "tag", "title", "url"]);
  });
});

describe("toEditablePushSettings", () => {
  test("leaves out a disabled kind that the registry no longer has", () => {
    const [kind] = Object.keys(ADMIN_ALERT_KINDS);

    expect(toEditablePushSettings({
      id: SUBSCRIPTION_ID,
      endpoint: SUBSCRIPTION.endpoint,
      deviceName: "Phone",
      severityLevel: PUSH_SEVERITY_LEVELS.ALL,
      internalEnabled: true,
      externalEnabled: false,
      disabledKinds: [kind, "removed_kind"],
      commentsEnabled: null,
      lastSuccessAt: null,
      lastFailureAt: null,
      createdAt: new Date(),
    })).toEqual({
      deviceName: "Phone",
      severityLevel: PUSH_SEVERITY_LEVELS.ALL,
      internalEnabled: true,
      externalEnabled: false,
      disabledKinds: [kind],
      // Null is the value of a device saved before the switch existed: comments are on.
      commentsEnabled: true,
    });
  });
});
