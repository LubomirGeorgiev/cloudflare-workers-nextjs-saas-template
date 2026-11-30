import { shouldLocalizePathname } from "@/i18n/localized-paths";

// A client-side navigation asks the same URL for a flight payload rather than a document, and a
// stored page must never answer one. The full gate below checks the rest of the router headers.
const PREFILTER_ROUTER_HEADER = "rsc";

/**
 * A cheap check, broader than the real gate, that decides whether to import the cache module. It
 * reads no route table. `resolveEdgeHtmlCacheEntry` calls it first, so it always covers the gate.
 */
export function mayBeStoredHtmlPage({
  headers,
  method,
  url,
}: {
  headers: Headers;
  method: string;
  url: URL;
}): boolean {
  return (
    (method === "GET" || method === "HEAD") &&
    url.search === "" &&
    !headers.has(PREFILTER_ROUTER_HEADER) &&
    shouldLocalizePathname(url.pathname)
  );
}
