import "server-only";
import { checkRateLimit, resetRateLimit } from "./rate-limit";
import { getIP } from "./get-IP";
import ms from "ms";
import { isLocalMode } from "./is-local";
import { isTestMode } from "./is-test-mode";
import { withSpan } from "./trace";

const UNKNOWN_IP_RATE_LIMIT_KEY = "unknown-ip";

const CHARGE_SPAN_NAME = "app.ratelimit.charge";
const BUCKET_ATTRIBUTE = "app.ratelimit.bucket";
const OUTCOME_ATTRIBUTE = "app.ratelimit.outcome";
const KEY_KIND_ATTRIBUTE = "app.ratelimit.key_kind";
const DEFERRED_ATTRIBUTE = "app.ratelimit.deferred";

const CHARGE_OUTCOME = {
  ALLOWED: "allowed",
  LIMITED: "limited",
  // KV refused the counter write (one key, about 1 write per second). The caller still gets a 429.
  STORE_RATE_LIMITED: "store_rate_limited",
} as const;

const KEY_KIND = {
  USER: "user",
  IP: "ip",
  UNKNOWN_IP: "unknown_ip",
} as const;

export interface RateLimitConfig {
  userIdentifier?: string;
  /**
   * A unique identifier for the rate limit.
   */
  identifier: string;
  /**
   * The maximum number of requests allowed within the window.
   */
  limit: number;
  /**
   * The time window in seconds.
   */
  windowInSeconds: number;
  /**
   * Persist successful counter writes after returning the response. Use only for soft, low-risk limits.
   */
  deferWrite?: boolean;
  /**
   * Clear this bucket after the wrapped action succeeds so only failed attempts consume it.
   * Intended for account-keyed sign-in limits; do not combine with `deferWrite`.
   */
  resetOnSuccess?: boolean;
}

// Common rate limit configurations
export const RATE_LIMITS = {
  SIGN_IN: {
    identifier: "sign-in",
    limit: 15,
    windowInSeconds: Math.floor(ms("60 minutes") / 1000),
  },
  SIGN_IN_ACCOUNT: {
    identifier: "sign-in-account",
    limit: 10,
    windowInSeconds: Math.floor(ms("60 minutes") / 1000),
  },
  GOOGLE_SSO_REQUEST: {
    identifier: "google-sso-request",
    limit: 15,
    windowInSeconds: Math.floor(ms("60 minutes") / 1000),
  },
  GOOGLE_SSO_CALLBACK: {
    identifier: "google-sso-callback",
    limit: 15,
    windowInSeconds: Math.floor(ms("60 minutes") / 1000),
  },
  SIGN_UP: {
    identifier: "sign-up",
    limit: 3,
    windowInSeconds: Math.floor(ms("1 hour") / 1000),
  },
  SIGN_OUT: {
    identifier: "sign-out",
    limit: 5,
    windowInSeconds: Math.floor(ms("10 minutes") / 1000),
  },
  RESET_PASSWORD: {
    identifier: "auth",
    limit: 7,
    windowInSeconds: Math.floor(ms("1 hour") / 1000),
  },
  DELETE_SESSION: {
    identifier: "delete-session",
    limit: 10,
    windowInSeconds: Math.floor(ms("10 minutes") / 1000),
  },
  EMAIL: {
    identifier: "email",
    limit: 10,
    windowInSeconds: Math.floor(ms("1 hour") / 1000),
  },
  FORGOT_PASSWORD: {
    identifier: "forgot-password",
    limit: 4,
    windowInSeconds: Math.floor(ms("1 hour") / 1000),
  },
  SETTINGS: {
    identifier: "settings",
    limit: 30,
    windowInSeconds: Math.floor(ms("1 minute") / 1000),
  },
  BILLING: {
    identifier: "billing",
    limit: 25,
    windowInSeconds: Math.floor(ms("5 minutes") / 1000),
  },
  TEAM_INVITE: {
    identifier: "team-invite",
    limit: 5,
    windowInSeconds: Math.floor(ms("1 hour") / 1000),
  },
  UPLOAD: {
    identifier: "upload",
    limit: 30,
    windowInSeconds: Math.floor(ms("5 minutes") / 1000),
  },
  CMS_MARKDOWN_API: {
    identifier: "cms-markdown-api",
    limit: 50,
    windowInSeconds: Math.floor(ms("1 minute") / 1000),
  },
  GET_SESSION_API: {
    identifier: "get-session-api",
    limit: 50,
    windowInSeconds: Math.floor(ms("1 minute") / 1000),
    deferWrite: true,
  },
  DOCS_SEARCH: {
    identifier: "docs-search",
    limit: 20,
    windowInSeconds: Math.floor(ms("1 minute") / 1000),
  },
  // Admin icon picker, shared by its search and its upload parse. Each search is one outbound call
  // to the icon service on a cache miss, so the budget stops a held-down key from sending a burst
  // of third-party requests.
  CMS_ICON_PICKER: {
    identifier: "cms-icon-picker",
    limit: 60,
    windowInSeconds: Math.floor(ms("1 minute") / 1000),
  },
  // Public API, keyed by the credential rather than the user: one leaked key cannot
  // exhaust the owner's other keys.
  API_AUTHED: {
    identifier: "api-authed",
    limit: 300,
    windowInSeconds: Math.floor(ms("1 minute") / 1000),
    // Deferred because this bucket is charged on the happy path of every authenticated request,
    // and awaiting bought less than it cost: a KV write is only immediately visible at the PoP
    // that made it, so the count is already up to 60s stale everywhere else either way.
    deferWrite: true,
  },
  // Admin alert ingest and heartbeat pings, keyed by the API key id. A machine in a loop cannot
  // fill the alert table or the push queue.
  ADMIN_ALERT_INGEST: {
    identifier: "admin-alert-ingest",
    limit: 60,
    windowInSeconds: Math.floor(ms("1 minute") / 1000),
  },
  // Charged only when a request fails to authenticate, so credential spraying is bounded
  // by IP without touching legitimate traffic. Not deferred, unlike API_AUTHED:
  // this is the adversarial limit, and it costs a failed request nothing to await.
  API_ANON: {
    identifier: "api-anon",
    limit: 20,
    windowInSeconds: Math.floor(ms("1 minute") / 1000),
  },
  // Open DCR is intentionally public, but registrations allocate provider and D1 records.
  // Keep a separate per-IP budget so forks can tune it without changing API traffic limits.
  OAUTH_DCR: {
    identifier: "oauth-dcr",
    limit: 10,
    windowInSeconds: Math.floor(ms("1 hour") / 1000),
  },
  // Token issuance creates provider KV records. Bound it independently from API traffic so a
  // valid authorization code or refresh token cannot be used for unbounded record churn.
  OAUTH_TOKEN_IP: {
    identifier: "oauth-token-ip",
    // Broad, because hosted agent platforms can send many users through shared egress.
    limit: 1_200,
    windowInSeconds: Math.floor(ms("1 minute") / 1000),
  },
  // Stable across authorization-code exchange and refresh-token rotation. This is the useful
  // record-churn ceiling; the broader IP bucket only catches identity spraying.
  OAUTH_TOKEN_IDENTITY: {
    identifier: "oauth-token-identity",
    limit: 30,
    windowInSeconds: Math.floor(ms("1 minute") / 1000),
  },
  // Revocations are rare (one per sign-out or disconnect), so a real client never reaches this
  // limit and a leaked token can still always be revoked. Not OAUTH_TOKEN_IP: that one is shared.
  OAUTH_REVOKE_IP: {
    identifier: "oauth-revoke-ip",
    limit: 60,
    windowInSeconds: Math.floor(ms("1 minute") / 1000),
  },
} as const;

// Docs copy interpolates a bucket's budget, and `t()` values must be scalars — so the published
// fields are named here rather than handing a whole config to the translator, which breaks the
// moment a non-scalar knob like `deferWrite` is added.
export function rateLimitDocsValues(config: RateLimitConfig): {
  limit: number;
  windowInSeconds: number;
} {
  return { limit: config.limit, windowInSeconds: config.windowInSeconds };
}

/** What a charged bucket has left, in the terms the `RateLimit-*` response headers state it. */
export interface RateLimitSnapshot {
  limit: number;
  remaining: number;
  /** Seconds until the current window resets. */
  resetSeconds: number;
  /** The window the limit applies over, for the quota-policy parameter. */
  windowInSeconds: number;
}

// `message` is log-only; `actionClient`'s `handleServerError` builds the
// localized user-facing copy from `retryAfterSeconds`.
export class RateLimitError extends Error {
  readonly retryAfterSeconds: number;
  /** The exhausted bucket, so a 429 can describe it with the same headers a 200 carries. */
  readonly quota?: RateLimitSnapshot;

  constructor(retryAfterSeconds: number, quota?: RateLimitSnapshot) {
    super(`Rate limit exceeded. Try again in ${retryAfterSeconds}s.`);
    this.name = "RateLimitError";
    this.retryAfterSeconds = retryAfterSeconds;
    this.quota = quota;
  }
}

// Charges one request against the bucket and throws once it is exhausted. Returns the resolved key
// as well, because a refund (`resetOnSuccess`) has to address the very bucket that was charged.
async function chargeBucket(
  config: RateLimitConfig
): Promise<{ key: string; quota: RateLimitSnapshot }> {
  return withSpan({
    name: CHARGE_SPAN_NAME,
    isExpected: (error) => error instanceof RateLimitError,
    run: async (span) => {
      // The IP is read only when the selector will use it.
      const ip = config.userIdentifier ? undefined : await getIP();
      const { key, kind } = selectRateLimitKey({ userIdentifier: config.userIdentifier, ip });

      if (kind === KEY_KIND.UNKNOWN_IP) {
        console.warn(
          `Rate limit "${config.identifier}" used ${UNKNOWN_IP_RATE_LIMIT_KEY} because the trusted client IP header was unavailable.`
        );
      }

      span.setAttributes({
        [BUCKET_ATTRIBUTE]: config.identifier,
        [KEY_KIND_ATTRIBUTE]: kind,
        [DEFERRED_ATTRIBUTE]: config.deferWrite === true,
      });

      const rateLimitResult = await checkRateLimit({
        key,
        options: {
          identifier: config.identifier,
          limit: config.limit,
          windowInSeconds: config.windowInSeconds,
          deferWrite: config.deferWrite,
        },
      });

      span.setAttribute(OUTCOME_ATTRIBUTE, selectChargeOutcome(rateLimitResult));

      const quota: RateLimitSnapshot = {
        limit: rateLimitResult.limit,
        remaining: Math.max(0, rateLimitResult.remaining),
        resetSeconds: Math.max(0, Math.ceil(rateLimitResult.reset - Date.now() / 1000)),
        windowInSeconds: config.windowInSeconds,
      };

      if (!rateLimitResult.success) {
        throw new RateLimitError(quota.resetSeconds, quota);
      }

      return { key, quota };
    },
  });
}

function selectChargeOutcome({
  success,
  isStoreRateLimited,
}: {
  success: boolean;
  isStoreRateLimited?: boolean;
}): (typeof CHARGE_OUTCOME)[keyof typeof CHARGE_OUTCOME] {
  if (success) {
    return CHARGE_OUTCOME.ALLOWED;
  }

  return isStoreRateLimited ? CHARGE_OUTCOME.STORE_RATE_LIMITED : CHARGE_OUTCOME.LIMITED;
}

// The one key order: the caller's identifier, then the trusted client IP, then one shared bucket.
// A truthiness test, so an empty identifier cannot collapse every request into one bucket.
function selectRateLimitKey({
  userIdentifier,
  ip,
}: {
  userIdentifier: string | undefined;
  ip: string | null | undefined;
}): { key: string; kind: (typeof KEY_KIND)[keyof typeof KEY_KIND] } {
  if (userIdentifier) {
    return { key: userIdentifier, kind: KEY_KIND.USER };
  }

  if (ip) {
    return { key: ip, kind: KEY_KIND.IP };
  }

  return { key: UNKNOWN_IP_RATE_LIMIT_KEY, kind: KEY_KIND.UNKNOWN_IP };
}

/**
 * Charge a bucket without wrapping any work, and report what the window has left so the caller can
 * publish it as headers. Null when throttling is bypassed (non-prod or test mode): a client must
 * not be handed a quota that nothing is enforcing.
 */
export async function consumeRateLimit(
  config: RateLimitConfig
): Promise<RateLimitSnapshot | null> {
  if (isLocalMode || isTestMode()) {
    return null;
  }

  return (await chargeBucket(config)).quota;
}

/**
 * Like `consumeRateLimit`, but a limiter fault (for example a KV error) logs and lets the request
 * through. Use only for soft public limits. An exhausted bucket still throws `RateLimitError`.
 */
export async function consumeRateLimitOrSkip(
  config: RateLimitConfig
): Promise<RateLimitSnapshot | null> {
  try {
    return await consumeRateLimit(config);
  } catch (error) {
    if (error instanceof RateLimitError) {
      throw error;
    }

    // The charge span already holds the exception. A KV error message can name the per-IP key.
    console.error(JSON.stringify({
      message: "Rate limit check failed; request allowed",
      provider: "kv",
      bucket: config.identifier,
      errorName: error instanceof Error ? error.name : "unknown",
    }));
    return null;
  }
}

export async function withRateLimit<T>(
  action: () => Promise<T>,
  config: RateLimitConfig
): Promise<T> {
  if (isLocalMode || isTestMode()) {
    return action();
  }

  const { key } = await chargeBucket(config);

  const result = await action();

  // The counter was incremented before the action ran; refund it on success so only
  // failed attempts consume the bucket. A failed reset must never fail the request.
  if (config.resetOnSuccess) {
    try {
      await resetRateLimit({
        key,
        identifier: config.identifier,
        windowInSeconds: config.windowInSeconds,
      });
    } catch (error) {
      console.error(
        `Failed to reset rate limit "${config.identifier}" after a successful attempt.`,
        error
      );
    }
  }

  return result;
}
