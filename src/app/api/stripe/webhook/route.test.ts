import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { STRIPE_WEBHOOK_BODY_MAX_BYTES } from "@/constants";
import { ADMIN_ALERT_DEDUPE_WINDOWS } from "@/lib/admin-alerts/alert-rules";
import { STRIPE_EVENT_RESULT } from "@/utils/stripe-webhook-handler";

const WEBHOOK_SPAN_NAME = "app.stripe.webhook";
const STRIPE_CALL_SPAN_NAME = "app.stripe.call";
const EVENT_TYPE_ATTRIBUTE = "app.stripe.event_type";
const OUTCOME_ATTRIBUTE = "app.stripe.outcome";
const HANDLED_EVENT_TYPE = "customer.subscription.updated";
const UNHANDLED_EVENT_TYPE = "charge.succeeded";

const {
  constructEventMock,
  enteredSpans,
  reconcileMock,
  recordAdminAlertMock,
  recordSpanExceptionMock,
  retrieveSubscriptionMock,
  spanAttributes,
} = vi.hoisted(() => ({
  constructEventMock: vi.fn(),
  enteredSpans: [] as string[],
  reconcileMock: vi.fn(),
  recordAdminAlertMock: vi.fn(async () => true),
  recordSpanExceptionMock: vi.fn(),
  retrieveSubscriptionMock: vi.fn(),
  spanAttributes: new Map<string, unknown>(),
}));

vi.mock("server-only", () => ({}));

// Only the webhook span's attributes are kept: the Stripe fetch opens its own child span.
vi.mock("@/utils/trace", () => ({
  recordSpanException: recordSpanExceptionMock,
  withSpan: ({ name, run }: { name: string; run: (span: unknown) => Promise<unknown> }) => {
    enteredSpans.push(name);
    const attributes = name === "app.stripe.webhook" ? spanAttributes : new Map<string, unknown>();

    return run({
      isTraced: true,
      setAttribute: (key: string, value: unknown) => {
        attributes.set(key, value);
      },
      setAttributes: (values: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(values)) {
          attributes.set(key, value);
        }
      },
    });
  },
}));

vi.mock("@/lib/stripe", () => ({
  getStripe: vi.fn(async () => ({
    subscriptions: { retrieve: retrieveSubscriptionMock },
    webhooks: { constructEventAsync: constructEventMock },
  })),
}));

vi.mock("@/utils/team-subscription", () => ({
  findTeamByStripeCustomerId: vi.fn(),
  reconcileTeamFromSubscription: reconcileMock,
}));

vi.mock("@/lib/admin-alerts/record-admin-alert", async () =>
  (await import("../../../../../tests/fixtures/admin-alert-mock")).mockRecordAdminAlertModule(recordAdminAlertMock));
vi.mock("@/utils/run-in-background", () => ({
  runInBackground: ({ promise }: { promise: Promise<unknown> }) => {
    void promise;
  },
}));

const { POST } = await import("./route");

describe("Stripe webhook span", () => {
  beforeEach(() => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_unit");
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_unit");
    vi.stubEnv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "pk_test_unit");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.mocked(console.error).mockRestore();
    vi.clearAllMocks();
    enteredSpans.length = 0;
    spanAttributes.clear();
  });

  test("tags a reconciled subscription event as ok", async () => {
    constructEventMock.mockResolvedValue(buildEvent(HANDLED_EVENT_TYPE));
    retrieveSubscriptionMock.mockResolvedValue({ id: "sub_1" });

    const response = await POST(signedRequest());

    expect(response.status).toBe(200);
    expect(reconcileMock).toHaveBeenCalledOnce();
    expect(enteredSpans).toEqual([WEBHOOK_SPAN_NAME, STRIPE_CALL_SPAN_NAME]);
    expect(Object.fromEntries(spanAttributes)).toEqual({
      [EVENT_TYPE_ATTRIBUTE]: HANDLED_EVENT_TYPE,
      [OUTCOME_ATTRIBUTE]: STRIPE_EVENT_RESULT.OK,
    });
  });

  test("tags an event type with no handler branch as ignored", async () => {
    constructEventMock.mockResolvedValue(buildEvent(UNHANDLED_EVENT_TYPE));

    const response = await POST(signedRequest());

    expect(response.status).toBe(200);
    expect(retrieveSubscriptionMock).not.toHaveBeenCalled();
    expect(spanAttributes.get(OUTCOME_ATTRIBUTE)).toBe(STRIPE_EVENT_RESULT.IGNORED);
  });

  test("tags a handled event with no subscription", async () => {
    constructEventMock.mockResolvedValue({
      type: "invoice.paid",
      data: { object: { object: "invoice", id: "in_1" } },
    });

    const response = await POST(signedRequest());

    expect(response.status).toBe(200);
    expect(spanAttributes.get(OUTCOME_ATTRIBUTE)).toBe(STRIPE_EVENT_RESULT.NO_SUBSCRIPTION);
  });

  test("tags a refused signature without an exception", async () => {
    const failure = new Error("signature mismatch");
    constructEventMock.mockRejectedValue(failure);

    const response = await POST(signedRequest());

    expect(response.status).toBe(400);
    expect(spanAttributes.get(OUTCOME_ATTRIBUTE)).toBe("bad_signature");
    expect(spanAttributes.has(EVENT_TYPE_ATTRIBUTE)).toBe(false);
    expect(recordSpanExceptionMock).not.toHaveBeenCalled();
  });

  test("tags a missing signature header as a bad request", async () => {
    const response = await POST(new Request("https://example.com/api/stripe/webhook", {
      method: "POST",
      body: "{}",
    }));

    expect(response.status).toBe(400);
    expect(constructEventMock).not.toHaveBeenCalled();
    expect(spanAttributes.get(OUTCOME_ATTRIBUTE)).toBe("bad_request");
  });

  // A string body carries no content-length here, so the streamed read is what refuses it.
  test("refuses an over-limit body with 413 before the signature check", async () => {
    const response = await POST(signedRequest(" ".repeat(STRIPE_WEBHOOK_BODY_MAX_BYTES + 1)));

    expect(response.status).toBe(413);
    expect(constructEventMock).not.toHaveBeenCalled();
    expect(spanAttributes.get(OUTCOME_ATTRIBUTE)).toBe("payload_too_large");
  });

  test("tags a template with no Stripe config as not configured", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "");
    vi.stubEnv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "");

    const response = await POST(signedRequest());

    expect(response.status).toBe(200);
    expect(spanAttributes.get(OUTCOME_ATTRIBUTE)).toBe("not_configured");
  });

  test("tags a handler failure, records it, and still returns 500 so Stripe retries", async () => {
    const failure = new Error("stripe unavailable");
    constructEventMock.mockResolvedValue(buildEvent(HANDLED_EVENT_TYPE));
    retrieveSubscriptionMock.mockRejectedValue(failure);

    const response = await POST(signedRequest());

    expect(response.status).toBe(500);
    expect(reconcileMock).not.toHaveBeenCalled();
    expect(spanAttributes.get(OUTCOME_ATTRIBUTE)).toBe("handler_error");
    expect(recordSpanExceptionMock).toHaveBeenCalledWith(expect.objectContaining({ error: failure }));
    expect(recordAdminAlertMock).toHaveBeenCalledWith({
      kind: "stripe_webhook_failed",
      subjectId: null,
      occurrenceId: HANDLED_EVENT_TYPE,
      details: { eventType: HANDLED_EVENT_TYPE },
      dedupeWindow: ADMIN_ALERT_DEDUPE_WINDOWS.DAY,
    });
  });

  test("records no webhook failure alert when the handler succeeds", async () => {
    constructEventMock.mockResolvedValue(buildEvent(HANDLED_EVENT_TYPE));
    retrieveSubscriptionMock.mockResolvedValue({ id: "sub_1" });

    await POST(signedRequest());

    expect(recordAdminAlertMock).not.toHaveBeenCalled();
  });
});

function buildEvent(type: string) {
  return { type, data: { object: { object: "subscription", id: "sub_1" } } };
}

// Signature checks are mocked, so any header value reaches `constructEventAsync`.
function signedRequest(body = "{}"): Request {
  return new Request("https://example.com/api/stripe/webhook", {
    method: "POST",
    body,
    headers: { "stripe-signature": "t=1,v1=unit" },
  });
}
