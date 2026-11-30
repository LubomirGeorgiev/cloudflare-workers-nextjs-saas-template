import "server-only";

import type { RateLimitSnapshot } from "@/utils/with-rate-limit";

// draft-polli-ratelimit-headers-02. `RateLimit-Limit` can carry the quota policy, so a client learns
// the window (`w=`) before its first 429.
const LIMIT_HEADER = "ratelimit-limit";
const REMAINING_HEADER = "ratelimit-remaining";
const RESET_HEADER = "ratelimit-reset";

export function rateLimitHeaders(quota: RateLimitSnapshot): Record<string, string> {
  return {
    [LIMIT_HEADER]: `${quota.limit}, ${quota.limit};w=${quota.windowInSeconds}`,
    [REMAINING_HEADER]: String(quota.remaining),
    [RESET_HEADER]: String(quota.resetSeconds),
  };
}

/**
 * Add quota headers to an existing response. Keep headers that are already there, so a 429 shows
 * the bucket that it hit.
 */
export function applyRateLimitHeaders({
  headers,
  quota,
}: {
  headers: Headers;
  quota: RateLimitSnapshot | null | undefined;
}): void {
  if (!quota || headers.has(LIMIT_HEADER)) {
    return;
  }

  for (const [name, value] of Object.entries(rateLimitHeaders(quota))) {
    headers.set(name, value);
  }
}
