import type Stripe from "stripe";
import { describe, expect, test } from "vitest";

import { selectDisputeAlert, selectSubscriptionEventAlert } from "./stripe-webhook-alerts";

const TEAM_ID = "team_1";
const TRIAL_END = 1_700_000_000;
const DAY_SECONDS = 24 * 60 * 60;

describe("selectSubscriptionEventAlert", () => {
  test("a failed invoice payment alerts the team with the amount and the attempt count", () => {
    const event = {
      type: "invoice.payment_failed",
      data: { object: { object: "invoice", id: "in_1", amount_due: 2900, currency: "eur", attempt_count: 2 } },
    } as Stripe.Event;

    expect(selectSubscriptionEventAlert({ event, subscription: subscription(), teamId: TEAM_ID })).toEqual({
      kind: "payment_failed",
      subjectId: TEAM_ID,
      occurrenceId: "in_1",
      teamId: TEAM_ID,
      details: { amountCents: 2900, currency: "eur", attemptCount: 2 },
    });
  });

  test("a canceled paid subscription alerts with its monthly list price", () => {
    const canceled = subscription({
      ended_at: TRIAL_END + 30 * DAY_SECONDS,
      items: [
        { unitAmount: 2900, interval: "month" },
        { unitAmount: 12_000, interval: "year", quantity: 2 },
      ],
    });

    expect(selectSubscriptionEventAlert({ event: deleted(), subscription: canceled, teamId: TEAM_ID })).toEqual({
      kind: "paid_subscription_canceled",
      subjectId: TEAM_ID,
      occurrenceId: canceled.id,
      teamId: TEAM_ID,
      details: { monthlyAmountCents: 2900 + 2000, currency: "eur" },
    });
  });

  test("a price without a flat monthly or yearly amount leaves the amount out", () => {
    const canceled = subscription({ ended_at: TRIAL_END + DAY_SECONDS, items: [{ unitAmount: 500, interval: "week" }] });

    expect(selectSubscriptionEventAlert({ event: deleted(), subscription: canceled, teamId: TEAM_ID })?.details)
      .toEqual({ currency: "eur" });
  });

  test("a trial that ends, or that the user cancels, does not alert", () => {
    for (const endedAt of [TRIAL_END, TRIAL_END - DAY_SECONDS]) {
      expect(selectSubscriptionEventAlert({
        event: deleted(),
        subscription: subscription({ ended_at: endedAt }),
        teamId: TEAM_ID,
      })).toBeNull();
    }
  });

  test("a subscription without a trial alerts when it ends", () => {
    const canceled = subscription({ trial_end: null, ended_at: TRIAL_END });

    expect(selectSubscriptionEventAlert({ event: deleted(), subscription: canceled, teamId: TEAM_ID })?.kind)
      .toBe("paid_subscription_canceled");
  });

  test("an expired incomplete subscription was never paid and does not alert", () => {
    const expired = subscription({ status: "incomplete_expired", trial_end: null, ended_at: TRIAL_END });

    expect(selectSubscriptionEventAlert({ event: deleted(), subscription: expired, teamId: TEAM_ID })).toBeNull();
  });

  test("other subscription events do not alert", () => {
    const event = { type: "customer.subscription.updated", data: { object: subscription() } } as Stripe.Event;

    expect(selectSubscriptionEventAlert({ event, subscription: subscription(), teamId: TEAM_ID })).toBeNull();
  });
});

describe("selectDisputeAlert", () => {
  const dispute = { object: "dispute", id: "dp_1", amount: 4900, currency: "usd" } as Stripe.Dispute;

  test("alerts the team of the charge with the dispute id, the amount, and the currency", () => {
    expect(selectDisputeAlert({ dispute, teamId: TEAM_ID })).toEqual({
      kind: "dispute_opened",
      subjectId: TEAM_ID,
      occurrenceId: dispute.id,
      teamId: TEAM_ID,
      details: { disputeId: dispute.id, amountCents: 4900, currency: "usd" },
    });
  });

  test("still alerts when no team owns the customer", () => {
    expect(selectDisputeAlert({ dispute, teamId: null })).toMatchObject({ subjectId: null, teamId: null });
  });
});

function deleted(): Stripe.Event {
  return { type: "customer.subscription.deleted", data: { object: subscription() } } as Stripe.Event;
}

function subscription({
  status = "canceled",
  trial_end = TRIAL_END,
  ended_at = null,
  items = [{ unitAmount: 2900, interval: "month" }],
}: {
  status?: Stripe.Subscription.Status;
  trial_end?: number | null;
  ended_at?: number | null;
  items?: Array<{ unitAmount: number; interval: string; quantity?: number }>;
} = {}): Stripe.Subscription {
  return {
    object: "subscription",
    id: "sub_1",
    status,
    currency: "eur",
    trial_end,
    ended_at,
    canceled_at: ended_at,
    items: {
      data: items.map(({ unitAmount, interval, quantity = 1 }) => ({
        quantity,
        price: { unit_amount: unitAmount, recurring: { interval, interval_count: 1 } },
      })),
    },
  } as unknown as Stripe.Subscription;
}
