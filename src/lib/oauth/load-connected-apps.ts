import "server-only";

// The grant module imports `cloudflare:workers` through the OAuth provider package. The build-time
// OpenAPI generator loads the API routes outside workerd, so code on that path imports it on demand.
export async function loadConnectedApps() {
  return import("@/lib/oauth/connected-apps");
}
