import type { Hono } from "hono";

import type { ApiPrincipal } from "@/lib/api/principal";
import type { RateLimitSnapshot } from "@/utils/with-rate-limit";

// The Hono environment for the API. `Bindings` is the Worker env. The auth middleware sets the
// principal as a context variable.
export interface ApiEnv {
  Bindings: Env;
  Variables: {
    principal: ApiPrincipal;
    /** The bucket this request was charged against, republished as `RateLimit-*` on the response. */
    rateLimitQuota?: RateLimitSnapshot;
  };
}

export type ApiApp = Hono<ApiEnv>;
