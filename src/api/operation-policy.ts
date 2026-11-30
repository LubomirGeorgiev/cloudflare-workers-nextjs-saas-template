import "server-only";

import type { MiddlewareHandler } from "hono";

import type { ApiEnv } from "@/api/types";

// Each guard stores its policy on itself, and the route-table audits read it from the handler. So
// a route without a declaration fails a test. The public and admin APIs use separate markers.

interface PolicyMarker<Policy> {
  carry: (args: { guard: MiddlewareHandler<ApiEnv>; policy: Policy }) => MiddlewareHandler<ApiEnv>;
  read: (handler: unknown) => Policy | undefined;
}

export function createPolicyMarker<Policy>(marker: string): PolicyMarker<Policy> {
  return {
    carry: ({ guard, policy }) => Object.assign(guard, { [marker]: policy }),
    read: (handler) => {
      if (typeof handler !== "function") {
        return undefined;
      }

      return Object.getOwnPropertyDescriptor(handler, marker)?.value as Policy | undefined;
    },
  };
}
