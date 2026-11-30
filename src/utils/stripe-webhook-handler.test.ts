import type Stripe from "stripe";
import { afterEach, describe, expect, test, vi } from "vitest";

import { EU_WITHDRAWAL_ENABLED } from "@/constants";

const {
  findTeamMock,
  flagFailedWithdrawalRefundMock,
  reconcileMock,
  recordAdminAlertMock,
  retrieveChargeMock,
} = vi.hoisted(() => ({
  findTeamMock: vi.fn(),
  flagFailedWithdrawalRefundMock: vi.fn(async () => true),
  reconcileMock: vi.fn(),
  recordAdminAlertMock: vi.fn(async () => true),
  retrieveChargeMock: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/utils/team-subscription", () => ({
  findTeamByStripeCustomerId: findTeamMock,
  reconcileTeamFromSubscription: reconcileMock,
}));
vi.mock("@/lib/billing/eu-withdrawal-recovery", () => ({ flagFailedWithdrawalRefund: flagFailedWithdrawalRefundMock }));
vi.mock("@/lib/admin-alerts/record-admin-alert", async () =>
  (await import("../../tests/fixtures/admin-alert-mock")).mockRecordAdminAlertModule(recordAdminAlertMock));
vi.mock("@/utils/run-in-background", () => ({
  runInBackground: ({ promise }: { promise: Promise<unknown> }) => {
    void promise;
  },
}));
vi.mock("@/lib/stripe", () => ({
  getStripe: vi.fn(async () => {
    throw new Error("the handler must use the injected Stripe client");
  }),
}));

const { handleStripeEvent, STRIPE_EVENT_RESULT } = await import("./stripe-webhook-handler");

const TEAM_ID = "team_1";
const REFUND = { id: "re_1", object: "refund", payment_intent: "pi_1" } as Stripe.Refund;
const REFUND_FAILED = { type: "refund.failed", data: { object: REFUND } } as Stripe.Event;

describe("handleStripeEvent refund.failed", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  test.skipIf(!EU_WITHDRAWAL_ENABLED)("passes a failed refund to the EU withdrawal flow", async () => {
    await expect(handleStripeEvent(REFUND_FAILED)).resolves.toBe(STRIPE_EVENT_RESULT.OK);

    expect(flagFailedWithdrawalRefundMock).toHaveBeenCalledWith({ refund: REFUND });
    expect(reconcileMock).not.toHaveBeenCalled();
  });

  test.skipIf(!EU_WITHDRAWAL_ENABLED)("ignores a failed refund that is not a withdrawal refund", async () => {
    flagFailedWithdrawalRefundMock.mockResolvedValueOnce(false);

    await expect(handleStripeEvent(REFUND_FAILED)).resolves.toBe(STRIPE_EVENT_RESULT.IGNORED);
  });

  test.skipIf(EU_WITHDRAWAL_ENABLED)("ignores a failed refund while the EU withdrawal is off", async () => {
    await expect(handleStripeEvent(REFUND_FAILED)).resolves.toBe(STRIPE_EVENT_RESULT.IGNORED);

    expect(flagFailedWithdrawalRefundMock).not.toHaveBeenCalled();
  });
});

describe("handleStripeEvent admin alerts", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  test("a failed invoice payment of a known team records payment_failed for that team", async () => {
    reconcileMock.mockResolvedValueOnce(TEAM_ID);

    await handleStripeEvent(invoiceFailedEvent(), { stripe: fakeStripe(paidSubscription()) });

    expect(recordAdminAlertMock).toHaveBeenCalledOnce();
    expect(recordAdminAlertMock).toHaveBeenCalledWith(expect.objectContaining({
      kind: "payment_failed",
      subjectId: TEAM_ID,
      teamId: TEAM_ID,
    }));
  });

  test("a deleted paid subscription records paid_subscription_canceled", async () => {
    reconcileMock.mockResolvedValueOnce(TEAM_ID);
    const subscription = paidSubscription();

    await handleStripeEvent(
      { type: "customer.subscription.deleted", data: { object: subscription } } as Stripe.Event,
      { stripe: fakeStripe(subscription) },
    );

    expect(recordAdminAlertMock).toHaveBeenCalledWith(expect.objectContaining({
      kind: "paid_subscription_canceled",
      subjectId: TEAM_ID,
    }));
  });

  test("an event for a subscription that no team owns records nothing", async () => {
    reconcileMock.mockResolvedValueOnce(null);

    await handleStripeEvent(invoiceFailedEvent(), { stripe: fakeStripe(paidSubscription()) });

    expect(recordAdminAlertMock).not.toHaveBeenCalled();
  });

  test("a new dispute maps the charge customer to the team and records dispute_opened", async () => {
    retrieveChargeMock.mockResolvedValueOnce({ id: "ch_1", object: "charge", customer: "cus_1" });
    findTeamMock.mockResolvedValueOnce({ id: TEAM_ID });

    await expect(handleStripeEvent(disputeEvent(), { stripe: fakeStripe(paidSubscription()) }))
      .resolves.toBe(STRIPE_EVENT_RESULT.OK);

    expect(retrieveChargeMock).toHaveBeenCalledWith("ch_1");
    expect(findTeamMock).toHaveBeenCalledWith("cus_1");
    expect(recordAdminAlertMock).toHaveBeenCalledWith({
      kind: "dispute_opened",
      subjectId: TEAM_ID,
      occurrenceId: "dp_1",
      teamId: TEAM_ID,
      details: { disputeId: "dp_1", amountCents: 4900, currency: "usd" },
    });
    expect(reconcileMock).not.toHaveBeenCalled();
  });

  test("a dispute whose customer has no team still records dispute_opened without a subject", async () => {
    retrieveChargeMock.mockResolvedValueOnce({ id: "ch_1", object: "charge", customer: "cus_unknown" });
    findTeamMock.mockResolvedValueOnce(undefined);

    await handleStripeEvent(disputeEvent(), { stripe: fakeStripe(paidSubscription()) });

    expect(recordAdminAlertMock).toHaveBeenCalledWith(expect.objectContaining({
      kind: "dispute_opened",
      subjectId: null,
    }));
  });

  // The throw gives a 500, so Stripe retries the event until the alert is stored.
  test("a dispute alert that D1 did not store throws", async () => {
    retrieveChargeMock.mockResolvedValueOnce({ id: "ch_1", object: "charge", customer: "cus_1" });
    findTeamMock.mockResolvedValueOnce({ id: TEAM_ID });
    recordAdminAlertMock.mockResolvedValueOnce(false);

    await expect(handleStripeEvent(disputeEvent(), { stripe: fakeStripe(paidSubscription()) })).rejects.toThrow();
  });

  // The throw gives a 500, so Stripe retries the event and the alert opens on the retry.
  test("a failed charge read throws and records no dispute", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    retrieveChargeMock.mockRejectedValueOnce(new Error("stripe unavailable"));

    await expect(handleStripeEvent(disputeEvent(), { stripe: fakeStripe(paidSubscription()) })).rejects.toThrow();

    expect(recordAdminAlertMock).not.toHaveBeenCalled();
    vi.mocked(console.error).mockRestore();
  });
});

function invoiceFailedEvent(): Stripe.Event {
  return {
    type: "invoice.payment_failed",
    data: {
      object: {
        object: "invoice",
        amount_due: 2900,
        currency: "eur",
        attempt_count: 1,
        parent: { subscription_details: { subscription: "sub_1" } },
      },
    },
  } as Stripe.Event;
}

function disputeEvent(): Stripe.Event {
  return {
    type: "charge.dispute.created",
    data: { object: { object: "dispute", id: "dp_1", charge: "ch_1", amount: 4900, currency: "usd" } },
  } as Stripe.Event;
}

function paidSubscription(): Stripe.Subscription {
  return {
    object: "subscription",
    id: "sub_1",
    status: "canceled",
    currency: "eur",
    trial_end: null,
    ended_at: 1_700_000_000,
    items: { data: [{ quantity: 1, price: { unit_amount: 2900, recurring: { interval: "month", interval_count: 1 } } }] },
  } as unknown as Stripe.Subscription;
}

function fakeStripe(subscription: Stripe.Subscription) {
  return {
    subscriptions: { retrieve: vi.fn(async () => subscription) },
    charges: { retrieve: retrieveChargeMock },
  };
}
