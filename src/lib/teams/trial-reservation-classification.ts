import Stripe from "stripe";

// Only these errors prove that Stripe created no subscription, so the reservation can be released.
// Keep it on any other error: a connection, API, or rate-limit error may have created one, and an
// idempotency conflict means a request with the same key is running now. Do not import the DB here.
const DEFINITE_STRIPE_FAILURE_ERRORS = [
  Stripe.errors.StripeCardError,
  Stripe.errors.StripeInvalidRequestError,
  Stripe.errors.StripeAuthenticationError,
  Stripe.errors.StripePermissionError,
  Stripe.errors.StripeInvalidGrantError,
] as const;

// The definite failures where Stripe refused the request itself, not our credentials or
// account. The payment method and price are fixed for one trial attempt, so a retry fails too.
const REQUEST_REJECTION_ERRORS = [
  Stripe.errors.StripeCardError,
  Stripe.errors.StripeInvalidRequestError,
] as const;

// True only when the error proves that Stripe created nothing. `instanceof` also rejects non-Stripe
// throws. Connection, API, rate-limit, and idempotency errors return false, so the caller keeps it.
export function isDefiniteStripeFailure(error: unknown): boolean {
  return DEFINITE_STRIPE_FAILURE_ERRORS.some((errorClass) => error instanceof errorClass);
}

// True when Stripe refused the trial subscription for its payment method or request, e.g. a
// method type that does not support the plan currency. Always a definite failure, so Stripe
// created nothing; the caller must not ask the customer to retry with the same method.
export function isPaymentMethodRejection(error: unknown): boolean {
  return isDefiniteStripeFailure(error)
    && REQUEST_REJECTION_ERRORS.some((errorClass) => error instanceof errorClass);
}
