import "server-only";

import type Stripe from "stripe";

import { EU_WITHDRAWAL_ENABLED } from "@/constants";
import { ADMIN_ALERT_LOG_EVENT } from "@/lib/admin-alerts/alert-rules";
import { recordAdminAlert } from "@/lib/admin-alerts/record-admin-alert";
import { getStripe } from "@/lib/stripe";
import { callStripe, STRIPE_OPERATIONS } from "@/lib/billing/stripe-call";
import { runInBackground } from "@/utils/run-in-background";
import { getStripeId } from "@/utils/stripe-id";
import { selectDisputeAlert, selectSubscriptionEventAlert } from "@/utils/stripe-webhook-alerts";
import { findTeamByStripeCustomerId, reconcileTeamFromSubscription } from "@/utils/team-subscription";

// Events we act on. All of them resolve to a subscription that we re-fetch and snapshot,
// so replays and out-of-order delivery converge to the same team state (idempotent).
const HANDLED_EVENTS = new Set<Stripe.Event["type"]>([
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  // Fires ~3 days before a trial ends; we re-snapshot, and it's the natural hook point
  // for a "trial ending soon" email in downstream projects.
  "customer.subscription.trial_will_end",
  "invoice.paid",
  "invoice.payment_failed",
  "invoice.payment_action_required",
]);

// Minimal shape we depend on so tests can inject a fake Stripe client.
// oxlint-disable-next-line project/no-unused-module-exports -- exported for injection in tests.
export interface StripeWebhookClient {
  subscriptions: {
    retrieve: (id: string) => Promise<Stripe.Subscription>;
  };
  charges: {
    retrieve: (id: string) => Promise<Stripe.Charge>;
  };
}

function getEventSubscriptionId(event: Stripe.Event): string | null {
  const object = event.data.object;

  if (object.object === "subscription" && typeof object.id === "string") {
    return object.id;
  }

  if (object.object === "invoice") {
    // On the current API version the subscription lives under invoice.parent.
    const fromParent = object.parent?.subscription_details?.subscription;
    if (typeof fromParent === "string") {
      return fromParent;
    }
    if (fromParent && typeof fromParent === "object" && typeof fromParent.id === "string") {
      return fromParent.id;
    }

    // Fallback for older payload shapes, which the current SDK types no longer declare.
    const legacy = "subscription" in object ? object.subscription : undefined;
    if (typeof legacy === "string") {
      return legacy;
    }
    if (legacy && typeof legacy === "object" && "id" in legacy && typeof legacy.id === "string") {
      return legacy.id;
    }
  }

  return null;
}

interface HandleStripeEventOptions {
  // Injectable for tests; defaults to the shared Stripe client.
  stripe?: StripeWebhookClient;
}

export async function handleStripeEvent(
  event: Stripe.Event,
  { stripe }: HandleStripeEventOptions = {},
): Promise<StripeEventResult> {
  // A refund that fails after its credit note leaves an EU withdrawal without its money back.
  if (event.type === "refund.failed") {
    return handleRefundFailed(event.data.object);
  }
  if (event.type === "charge.dispute.created") {
    return handleDisputeCreated({ dispute: event.data.object, stripe });
  }
  if (!HANDLED_EVENTS.has(event.type)) {
    return STRIPE_EVENT_RESULT.IGNORED;
  }

  const subscriptionId = getEventSubscriptionId(event);
  if (!subscriptionId) {
    return STRIPE_EVENT_RESULT.NO_SUBSCRIPTION;
  }

  const client = stripe ?? (await getStripe());

  // Re-fetch the subscription so we always write Stripe's latest state (source of truth).
  let subscription: Stripe.Subscription;
  try {
    subscription = await callStripe({
      operation: STRIPE_OPERATIONS.subscriptionsRetrieve,
      run: () => client.subscriptions.retrieve(subscriptionId),
    });
  } catch (error) {
    console.error("Failed to retrieve subscription for webhook", { subscriptionId, error });
    throw error;
  }

  const teamId = await reconcileTeamFromSubscription({ subscription });
  const alert = teamId ? selectSubscriptionEventAlert({ event, subscription, teamId }) : null;
  if (alert) {
    runInBackground({ operation: ADMIN_ALERT_LOG_EVENT, promise: recordAdminAlert(alert) });
  }

  return STRIPE_EVENT_RESULT.OK;
}

// The alert is the only effect of this event. A failed charge read or alert store throws, so the
// route answers 500 and Stripe retries. The dispute id keeps a retry on the same row.
async function handleDisputeCreated({
  dispute,
  stripe,
}: {
  dispute: Stripe.Dispute;
  stripe: StripeWebhookClient | undefined;
}): Promise<StripeEventResult> {
  const charge = typeof dispute.charge === "string"
    ? await retrieveCharge({ chargeId: dispute.charge, stripe: stripe ?? (await getStripe()) })
    : dispute.charge;
  const customerId = getStripeId(charge.customer);
  const team = customerId ? await findTeamByStripeCustomerId(customerId) : undefined;

  if (!(await recordAdminAlert(selectDisputeAlert({ dispute, teamId: team?.id ?? null })))) {
    throw new Error(DISPUTE_ALERT_STORE_FAILED);
  }

  return STRIPE_EVENT_RESULT.OK;
}

async function retrieveCharge({
  chargeId,
  stripe,
}: {
  chargeId: string;
  stripe: StripeWebhookClient;
}): Promise<Stripe.Charge> {
  return callStripe({
    operation: STRIPE_OPERATIONS.chargesRetrieve,
    run: () => stripe.charges.retrieve(chargeId),
  });
}

// Imported only here, so the withdrawal graph stays off the webhook path of every other event.
async function handleRefundFailed(refund: Stripe.Refund): Promise<StripeEventResult> {
  if (!EU_WITHDRAWAL_ENABLED) {
    return STRIPE_EVENT_RESULT.IGNORED;
  }
  const { flagFailedWithdrawalRefund } = await import("@/lib/billing/eu-withdrawal-recovery");

  return (await flagFailedWithdrawalRefund({ refund })) ? STRIPE_EVENT_RESULT.OK : STRIPE_EVENT_RESULT.IGNORED;
}

// A fixed message: `recordAdminAlert` already logged the store failure with its error name.
const DISPUTE_ALERT_STORE_FAILED = "Dispute alert store failed";

// Keep these low-cardinality: `src/app/api/stripe/webhook/route.ts` puts them on a trace span.
export const STRIPE_EVENT_RESULT = {
  IGNORED: "ignored",
  NO_SUBSCRIPTION: "no_subscription",
  OK: "ok",
} as const;

type StripeEventResult = (typeof STRIPE_EVENT_RESULT)[keyof typeof STRIPE_EVENT_RESULT];
