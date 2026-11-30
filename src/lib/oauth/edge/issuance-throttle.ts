import "server-only";

import type { ApiRateLimitName } from "@/api/middleware/rate-limit";
import { oauthCoreOptions } from "@/lib/oauth/provider-config";

// Count registration and token issuance before the provider handles the request, or an attacker
// can create provider KV records before the 429. Only a digest of a token form enters limiter keys
// or logs. RFC 7009 revocations use OAUTH_REVOKE_IP instead.

type IssuanceEndpoint = "dcr" | "token";

interface IssuanceThrottlePlan {
  endpoint: IssuanceEndpoint;
  policies: Array<{ rateLimit: ApiRateLimitName; userIdentifier: string }>;
}

export const ISSUANCE_FAILURE_LOG: Record<IssuanceEndpoint, string> = {
  dcr: "OAuth DCR rate limiting failed",
  token: "OAuth token rate limiting failed",
};

// Derived from the provider's own configuration rather than restating the constants: when the DCR
// kill-switch is off `clientRegistrationEndpoint` is absent, the provider serves no registration
// endpoint at all, and the path is correctly left unthrottled by the same fact.
const THROTTLED_ISSUANCE_PATHS = new Map<string, IssuanceEndpoint>([
  ...(oauthCoreOptions.clientRegistrationEndpoint
    ? [[oauthCoreOptions.clientRegistrationEndpoint, "dcr"] as const]
    : []),
  [oauthCoreOptions.tokenEndpoint, "token"],
]);

async function inspectTokenIdentity(request: Request) {
  try {
    const { inspectOAuthTokenRateLimitIdentity } = await import("@/lib/oauth/token-rate-limit");

    return await inspectOAuthTokenRateLimitIdentity(request);
  } catch (error) {
    // Classification is part of the soft limiter, not OAuth correctness. If it fails, preserve
    // token issuance and revocation rather than letting an auxiliary control take auth down.
    console.error("OAuth token rate limit classification failed", error);
    return null;
  }
}

/** The buckets this request must clear before the provider sees it, or null for no throttling. */
export async function resolveIssuanceThrottlePlan({
  pathname,
  request,
  clientIp,
}: {
  pathname: string;
  request: Request;
  clientIp: string;
}): Promise<IssuanceThrottlePlan | null> {
  const endpoint = THROTTLED_ISSUANCE_PATHS.get(pathname);

  if (!endpoint) {
    return null;
  }

  if (endpoint === "dcr") {
    return { endpoint, policies: [{ rateLimit: "OAUTH_DCR", userIdentifier: clientIp }] };
  }

  const inspection = await inspectTokenIdentity(request);
  if (!inspection) {
    return null;
  }

  // The provider fetches a URL `client_id` as client metadata (CIMD), so an unthrottled
  // revocation would make the Worker a fetch relay.
  if (inspection.isRevocationRequest) {
    return { endpoint, policies: [{ rateLimit: "OAUTH_REVOKE_IP", userIdentifier: clientIp }] };
  }

  return {
    endpoint,
    policies: [
      { rateLimit: "OAUTH_TOKEN_IP", userIdentifier: clientIp },
      ...(inspection.fingerprint
        ? [{ rateLimit: "OAUTH_TOKEN_IDENTITY" as const, userIdentifier: inspection.fingerprint }]
        : []),
    ],
  };
}
