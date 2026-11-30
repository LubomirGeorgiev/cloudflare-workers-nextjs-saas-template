import type Stripe from "stripe";

import type { RecordAdminAlertParams } from "@/lib/admin-alerts/record-admin-alert";

// The Stripe recurring intervals that convert to a monthly amount. Other intervals give no amount.
const MONTHS_PER_INTERVAL: Partial<Record<string, number>> = {
  month: 1,
  year: 12,
};

/**
 * The admin alert of a subscription event after its reconcile, or null. The invoice or the
 * subscription is the occurrence, so a Stripe retry adds to its `count`, and a new one opens a row.
 */
export function selectSubscriptionEventAlert({
  event,
  subscription,
  teamId,
}: {
  event: Stripe.Event;
  subscription: Stripe.Subscription;
  teamId: string;
}): RecordAdminAlertParams | null {
  if (event.type === "invoice.payment_failed") {
    const invoice = event.data.object;

    return {
      kind: "payment_failed",
      subjectId: teamId,
      occurrenceId: invoice.id,
      teamId,
      details: {
        amountCents: invoice.amount_due,
        currency: invoice.currency,
        attemptCount: invoice.attempt_count,
      },
    };
  }

  if (event.type === "customer.subscription.deleted" && isPaidSubscriptionEnd(subscription)) {
    const monthlyAmountCents = selectMonthlyAmountCents(subscription);

    return {
      kind: "paid_subscription_canceled",
      subjectId: teamId,
      occurrenceId: subscription.id,
      teamId,
      details: monthlyAmountCents === null
        ? { currency: subscription.currency }
        : { monthlyAmountCents, currency: subscription.currency },
    };
  }

  return null;
}

/** The admin alert of a new dispute: one row for each dispute. Without a team, it links to the team list. */
export function selectDisputeAlert({
  dispute,
  teamId,
}: {
  dispute: Stripe.Dispute;
  teamId: string | null;
}): RecordAdminAlertParams {
  return {
    kind: "dispute_opened",
    subjectId: teamId,
    occurrenceId: dispute.id,
    teamId,
    details: { disputeId: dispute.id, amountCents: dispute.amount, currency: dispute.currency },
  };
}

/**
 * True when a paid subscription ended. A subscription that ended on or before its trial end was a
 * trial, also when the user canceled during the trial. `incomplete_expired` was never paid.
 */
function isPaidSubscriptionEnd(subscription: Stripe.Subscription): boolean {
  if (subscription.status !== "canceled") {
    return false;
  }

  const endedAt = subscription.ended_at ?? subscription.canceled_at ?? null;
  const trialEnd = subscription.trial_end ?? null;

  return trialEnd === null || endedAt === null || endedAt > trialEnd;
}

/** The list price for one month of all items, before discounts and tax. Null when an item has no flat price. */
function selectMonthlyAmountCents(subscription: Stripe.Subscription): number | null {
  const amounts = (subscription.items?.data ?? []).map(itemMonthlyAmount);
  if (amounts.length === 0 || amounts.includes(null)) {
    return null;
  }

  return Math.round(amounts.reduce<number>((total, amount) => total + (amount ?? 0), 0));
}

function itemMonthlyAmount(item: Stripe.SubscriptionItem): number | null {
  const recurring = item.price?.recurring;
  const months = recurring ? MONTHS_PER_INTERVAL[recurring.interval] : undefined;
  const unitAmount = item.price?.unit_amount;
  if (!recurring || months === undefined || typeof unitAmount !== "number") {
    return null;
  }

  return (unitAmount * (item.quantity ?? 1)) / (months * (recurring.interval_count || 1));
}
