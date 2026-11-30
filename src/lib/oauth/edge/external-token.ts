import "server-only";

import type { ApiKeyBearerProps } from "@/lib/oauth/bearer-props";
import { getApiKeyPrincipal } from "@/utils/kv-api-key";

// A bearer token that is not a provider token gets one chance as an API key. Props authenticate
// the request. Null gives the provider's `invalid_token` response with the RFC 9728 header.
// fallow-ignore-next-line unused-export -- Reached through a lazy `import()` in worker-entrypoint.ts.
export async function resolveApiKeyToken(
  token: string,
): Promise<{ props: ApiKeyBearerProps } | null> {
  const principal = await getApiKeyPrincipal(token);

  if (!principal) {
    return null;
  }

  return { props: { credentialKind: "api-key", principal } satisfies ApiKeyBearerProps };
}
