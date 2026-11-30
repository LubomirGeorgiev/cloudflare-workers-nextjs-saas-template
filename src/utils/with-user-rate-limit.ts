import "server-only";

import { getCurrentSession } from "@/utils/auth";
import { withRateLimit, type RateLimitConfig } from "@/utils/with-rate-limit";

// Rate-limits an authenticated caller by user, not by IP: one IP can be a full office. Anonymous
// callers still use the IP key. This is a separate module because the API and MCP hot path imports
// `with-rate-limit.ts` and must not load auth. See docs/worker-hot-path-and-bundle-size.md.
export async function withUserRateLimit<T>(
  action: () => Promise<T>,
  config: RateLimitConfig
): Promise<T> {
  const session = await getCurrentSession();

  return withRateLimit(action, { ...config, userIdentifier: session?.userId });
}
