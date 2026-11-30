import "server-only";

import { getOAuthApi, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { env } from "cloudflare:workers";

import { oauthCoreOptions } from "@/lib/oauth/provider-config";

// Server code reads env through `cloudflare:workers`, not the env object that gets
// `env.OAUTH_PROVIDER`, so build the helpers here. The library validates a routing configuration
// even for helpers, so these handlers exist only for that check.
const NOOP_HANDLER = { fetch: () => new Response(null, { status: 404 }) };

export function getOAuthHelpers(): OAuthHelpers {
  return getOAuthApi<Env>(
    {
      ...oauthCoreOptions,
      defaultHandler: NOOP_HANDLER,
      apiRoute: [],
      apiHandler: NOOP_HANDLER,
    },
    env,
  );
}
