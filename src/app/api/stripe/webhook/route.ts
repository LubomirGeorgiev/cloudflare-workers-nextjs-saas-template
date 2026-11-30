import "server-only";

import Stripe from "stripe";
import { STRIPE_WEBHOOK_BODY_MAX_BYTES } from "@/constants";
import { ADMIN_ALERT_DEDUPE_WINDOWS, ADMIN_ALERT_LOG_EVENT } from "@/lib/admin-alerts/alert-rules";
import { recordAdminAlert } from "@/lib/admin-alerts/record-admin-alert";
import { getStripe } from "@/lib/stripe";
import { readBoundedRequestBody } from "@/utils/bounded-request-body";
import { runInBackground } from "@/utils/run-in-background";
import { handleStripeEvent, STRIPE_EVENT_RESULT } from "@/utils/stripe-webhook-handler";
import { recordSpanException, withSpan } from "@/utils/trace";

// Never put the payload, customer ids, or amounts on the span. The event type is a fixed catalog.
const WEBHOOK_SPAN_NAME = "app.stripe.webhook";
const EVENT_TYPE_ATTRIBUTE = "app.stripe.event_type";
const OUTCOME_ATTRIBUTE = "app.stripe.outcome";

// Stripe webhook endpoint. Unauthenticated (Stripe calls it directly) — do NOT wrap in
// auth/CSRF/rate-limit middleware. Signature verification is the auth boundary.
export async function POST(request: Request): Promise<Response> {
  // The span covers the whole body, so a refused signature is visible next to handler failures.
  return withSpan({
    name: WEBHOOK_SPAN_NAME,
    run: (span) => handleWebhook({ request, span }),
  });
}

async function handleWebhook({ request, span }: { request: Request; span: Span }): Promise<Response> {
  // Only a template with NO Stripe config may no-op. A partial config (keys set but
  // webhook secret missing) must fall through to the 400 below so Stripe reports
  // failed deliveries instead of silently dropping lifecycle events.
  const hasAnyStripeConfig = Boolean(
    process.env.STRIPE_SECRET_KEY ||
    process.env.STRIPE_WEBHOOK_SECRET ||
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
  );
  if (!hasAnyStripeConfig) {
    span.setAttribute(OUTCOME_ATTRIBUTE, WEBHOOK_OUTCOME.NOT_CONFIGURED);
    return new Response(null, { status: 200 });
  }

  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  const signature = request.headers.get("stripe-signature");

  if (!secret || !signature) {
    span.setAttribute(OUTCOME_ATTRIBUTE, WEBHOOK_OUTCOME.BAD_REQUEST);
    return new Response("Bad request", { status: 400 });
  }

  const bodyRead = await readWebhookBody({ request, span });
  if ("refusal" in bodyRead) {
    return bodyRead.refusal;
  }
  const { body } = bodyRead;

  let event: Stripe.Event;
  try {
    event = await (await getStripe()).webhooks.constructEventAsync(
      body,
      signature,
      secret,
      undefined,
      // Workers-compatible crypto — the synchronous constructEvent() uses Node crypto
      // and does not run on Cloudflare Workers.
      Stripe.createSubtleCryptoProvider(),
    );
  } catch (error) {
    // A refused signature is an expected 400, so the outcome records it, not an exception.
    console.error("Stripe webhook signature verification failed", error);
    span.setAttribute(OUTCOME_ATTRIBUTE, WEBHOOK_OUTCOME.BAD_SIGNATURE);
    return new Response("Webhook signature verification failed", { status: 400 });
  }

  span.setAttribute(EVENT_TYPE_ATTRIBUTE, event.type);

  try {
    const result = await handleStripeEvent(event);
    span.setAttribute(OUTCOME_ATTRIBUTE, result);
  } catch (error) {
    console.error("Stripe webhook handler failed", { type: event.type, error });
    recordSpanException({ span, error });
    span.setAttribute(OUTCOME_ATTRIBUTE, WEBHOOK_OUTCOME.HANDLER_ERROR);
    // The event type is the occurrence, so each broken handler opens one row for each UTC day.
    runInBackground({
      operation: ADMIN_ALERT_LOG_EVENT,
      promise: recordAdminAlert({
        kind: "stripe_webhook_failed",
        subjectId: null,
        occurrenceId: event.type,
        details: { eventType: event.type },
        dedupeWindow: ADMIN_ALERT_DEDUPE_WINDOWS.DAY,
      }),
    });
    // 500 tells Stripe to retry; our handlers are idempotent so retries are safe.
    return new Response("Webhook handler error", { status: 500 });
  }

  return new Response(null, { status: 200 });
}

// RAW body is required for signature verification — never request.json() here. The read stops at
// the cap, because this route is public and the signature check needs the whole body first.
async function readWebhookBody({
  request,
  span,
}: {
  request: Request;
  span: Span;
}): Promise<{ body: string } | { refusal: Response }> {
  const { exceededLimit, text } = await readBoundedRequestBody({
    request,
    maxBytes: STRIPE_WEBHOOK_BODY_MAX_BYTES,
  });
  if (exceededLimit) {
    span.setAttribute(OUTCOME_ATTRIBUTE, WEBHOOK_OUTCOME.PAYLOAD_TOO_LARGE);
    return { refusal: new Response("Payload too large", { status: 413 }) };
  }
  if (text === null) {
    span.setAttribute(OUTCOME_ATTRIBUTE, WEBHOOK_OUTCOME.BAD_REQUEST);
    return { refusal: new Response("Bad request", { status: 400 }) };
  }

  return { body: text };
}

// Every value of `app.stripe.outcome`: the handler's own results, plus the answers this route gives.
const WEBHOOK_OUTCOME = {
  ...STRIPE_EVENT_RESULT,
  BAD_REQUEST: "bad_request",
  BAD_SIGNATURE: "bad_signature",
  HANDLER_ERROR: "handler_error",
  NOT_CONFIGURED: "not_configured",
  PAYLOAD_TOO_LARGE: "payload_too_large",
} as const;
