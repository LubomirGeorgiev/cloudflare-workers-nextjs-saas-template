import type Stripe from "stripe";

type BillingStatusKey =
  | "statusActive"
  | "statusTrialing"
  | "statusPastDue"
  | "statusCanceled"
  | "statusIncomplete"
  | "statusUnpaid"
  | "statusPaused";

interface StripeSubscriptionTransitionPolicy {
  // Whether the team retains the plan represented by the Stripe subscription's price.
  plan: "retain" | "free";
  // Whether the local Stripe subscription reference must remain available for the next action.
  subscription: "retain" | "clear";
  // Whether the local subscription status is written or cleared (an abandoned checkout
  // should leave no lingering status on the team).
  statusWrite: "retain" | "clear";
  // How a request to begin a new subscription handles this existing Stripe subscription.
  subscribe: "block" | "cancel" | "allow";
  // Whether an immediate cancel from this status must raise a final invoice for money already
  // owed. Required on every status, so a status added later cannot default silently into
  // discarding revenue. Every cancel path reads it through `cancelParamsForStatus`.
  invoiceOnCancel: boolean;
  // Whether a consumer may withdraw from this subscription under EU law (`eu-withdrawal-selectors.ts`).
  // Required, so a new status must decide it.
  euWithdrawable: boolean;
  // Whether the paid plan's entitlements are unlocked.
  grantsPaidAccess: boolean;
  needsPaymentAction: boolean;
  statusKey: BillingStatusKey;
}

// Keep all Stripe subscription statuses and their local lifecycle decisions together.
// `unpaid` and `paused` are retained only long enough to cancel before a replacement
// subscription is created; neither state keeps the team's paid plan or entitlements.
export const STRIPE_SUBSCRIPTION_TRANSITION_POLICY = {
  active: {
    plan: "retain",
    subscription: "retain",
    statusWrite: "retain",
    subscribe: "block",
    // The subscription ran. Any proration or usage on it is owed to us.
    invoiceOnCancel: true,
    euWithdrawable: true,
    grantsPaidAccess: true,
    needsPaymentAction: false,
    statusKey: "statusActive",
  },
  trialing: {
    plan: "retain",
    subscription: "retain",
    statusWrite: "retain",
    subscribe: "block",
    // The subscription ran. Any proration or usage on it is owed to us.
    invoiceOnCancel: true,
    euWithdrawable: true,
    grantsPaidAccess: true,
    needsPaymentAction: false,
    statusKey: "statusTrialing",
  },
  past_due: {
    plan: "retain",
    subscription: "retain",
    statusWrite: "retain",
    subscribe: "block",
    // The subscription ran. Any proration or usage on it is owed to us.
    invoiceOnCancel: true,
    euWithdrawable: true,
    grantsPaidAccess: false,
    needsPaymentAction: true,
    statusKey: "statusPastDue",
  },
  incomplete: {
    plan: "retain",
    subscription: "retain",
    statusWrite: "retain",
    subscribe: "cancel",
    // Nothing was ever collected, so there is nothing owed to invoice.
    invoiceOnCancel: false,
    euWithdrawable: false,
    grantsPaidAccess: false,
    needsPaymentAction: true,
    statusKey: "statusIncomplete",
  },
  incomplete_expired: {
    plan: "free",
    subscription: "clear",
    statusWrite: "clear",
    subscribe: "allow",
    // Terminal: Stripe has nothing left to cancel or to bill.
    invoiceOnCancel: false,
    euWithdrawable: false,
    grantsPaidAccess: false,
    needsPaymentAction: false,
    statusKey: "statusIncomplete",
  },
  canceled: {
    plan: "free",
    subscription: "clear",
    statusWrite: "retain",
    subscribe: "allow",
    // Terminal: Stripe has nothing left to cancel or to bill.
    invoiceOnCancel: false,
    euWithdrawable: false,
    grantsPaidAccess: false,
    needsPaymentAction: false,
    statusKey: "statusCanceled",
  },
  unpaid: {
    plan: "free",
    subscription: "retain",
    statusWrite: "retain",
    subscribe: "cancel",
    // The subscription ran. Any proration or usage on it is owed to us.
    invoiceOnCancel: true,
    euWithdrawable: false,
    grantsPaidAccess: false,
    needsPaymentAction: false,
    statusKey: "statusUnpaid",
  },
  paused: {
    plan: "free",
    subscription: "retain",
    statusWrite: "retain",
    subscribe: "cancel",
    // The subscription ran. Any proration or usage on it is owed to us.
    invoiceOnCancel: true,
    euWithdrawable: false,
    grantsPaidAccess: false,
    needsPaymentAction: false,
    statusKey: "statusPaused",
  },
} as const satisfies Record<Stripe.Subscription.Status, StripeSubscriptionTransitionPolicy>;

export function getStripeSubscriptionTransitionPolicy(status: string | null | undefined) {
  if (!status || !(status in STRIPE_SUBSCRIPTION_TRANSITION_POLICY)) {
    return null;
  }

  return STRIPE_SUBSCRIPTION_TRANSITION_POLICY[
    status as keyof typeof STRIPE_SUBSCRIPTION_TRANSITION_POLICY
  ];
}

// A past_due subscription blocks a new checkout and gives no paid access, so the team can
// only pay the open invoice or cancel. Waiting for Stripe to end the retries takes weeks.
export function mustPayOrCancel(status: string | null | undefined): boolean {
  const policy = getStripeSubscriptionTransitionPolicy(status);
  return policy?.subscribe === "block" && !policy.grantsPaidAccess;
}

/**
 * The parameters for an immediate cancel of a subscription in `status`. Every cancel uses them,
 * except the EU withdrawal and the race and orphan cleanups. See "Billing" in
 * docs/account-suspension-and-blocklist.md for the Stripe defaults and the metered-billing rule.
 */
export function cancelParamsForStatus(status: string | null | undefined): StripeCancelParams {
  return {
    // An unknown status may have run, so it bills what is owed rather than discard it.
    invoice_now: getStripeSubscriptionTransitionPolicy(status)?.invoiceOnCancel ?? true,
    prorate: false,
  };
}

// The EU withdrawal refunds from the paid invoices it read before the cancel. A final invoice
// would bill the consumer after that sum, and a proration credit would pay them twice.
export const WITHDRAWAL_CANCEL_PARAMS = {
  invoice_now: false,
  prorate: false,
} as const satisfies StripeCancelParams;

interface StripeCancelParams {
  invoice_now: boolean;
  prorate: false;
}
