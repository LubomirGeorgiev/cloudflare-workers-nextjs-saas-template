# Edge caching

What the Cloudflare edge stores in front of this Worker, and what it must never store.

## Two cache layers

A public page goes through two different caches. Do not confuse them:

1. **Workers Caching, in front of the Worker, stores no page.** A hit there skips the Worker and
   the locale redirect. The response that a visitor gets keeps the page's own `no-store` policy.
2. **The Cache API, inside the Worker, stores the rendered page.** `caches.default` holds a copy
   under a synthetic key. A warm anonymous request reads that copy and does not run the app
   render. The Worker still runs, so the locale decision still runs.

### Why the visitor response stays uncacheable

Every public page under `src/app/[locale]/` renders on each request. The root layout,
`src/app/[locale]/layout.tsx`, exports `dynamic = "force-dynamic"`. No page exports `revalidate`
or `dynamic = "force-static"`. `tests/e2e/cache-headers.test.ts` fails if one does.

Keep the layout export. Without it, Vinext takes the shortest `cacheLife` of the `"use cache"`
reads in a render as the page's revalidate interval. A page with no `revalidate` export then came
back with `s-maxage=3600`. A child segment can override the layout's `dynamic`, so the E2E test
checks the pages, not the layout.

The reason is the locale redirect. `src/proxy.ts` runs `decideLocaleRoute` on every page request.
It rewrites a bare default-locale path to its `[locale]` route. It redirects a visitor with a
locale cookie or a matching `Accept-Language` to their locale. This runs inside the Worker, and an
edge hit in Workers Caching skips it.

We measured this on the deployed site. After `/` was stored, a request with `Accept-Language: es`
or with the `es` locale cookie got the stored English page with a `HIT`. A cold request got a
`307` to `/es`. The cache key names the path and `Accept`, but not the locale signals. So the
first visitor after a deploy chose the language for everyone.

From `vinext@1.0.0-beta.9`, Vinext's CDN adapter marks every route that middleware can reach as
dynamic and sets `no-store` on it, for the same reason. The template does not configure that
adapter. `cache.cdn` is absent from `vite.config.ts`, and the deploy runs no warmup stage.

### The stored page

`src/lib/edge/edge-html-cache.ts` owns the inner layer, and `worker-entrypoint.ts` calls it. It
removed 390–450 ms of app render from the warm TTFB of every public page.

**The key is synthetic:** `https://<SITE_DOMAIN>/__edge-html/<build id><served pathname>`. No
request uses this URL, so the two layers stay apart. If the cache stored the visitor response
instead, the page would need a `public` policy. A `no-store` answer to the same URL would then
drop the stored copy for every visitor in that data center (see "An uncacheable response drops
every variant" below). A signed-in visitor cannot reach this key, so cannot evict it. The key uses
`SITE_DOMAIN`, not the request host, because the purge runs without a request and must name the
same key.

**The stored copy is a changed clone of the response:**

- Its `cache-control` is `EDGE_HTML_CACHE_CONTROL` (`public, s-maxage=…`). The Cache API honors
  it, and it overrides the page's `no-store`.
- Its `Set-Cookie` is removed, because one copy answers every anonymous visitor.
- The visitor's own cache policy goes in a private header, and a hit puts it back.

Neither a hit nor a miss sets a cookie. Only an explicit choice writes the locale cookie
(`src/i18n/locale-cookie.ts` names the writers). `src/proxy.ts` and this cache only read it.
`tests/integration/worker-edge.test.ts` pins this rule. So a hit and a miss leave the Worker with
the same headers, and `tests/e2e/cache-headers.test.ts` still sees an uncacheable page.

**Diagnostics:**

- Every HTML response has `x-edge-html-cache: hit | miss | bypass`. `pnpm metrics:ttfb` prints it
  next to `cf-cache-status` in its `cache=` field.
- A hit also has `x-edge-html-cache-age`, in whole seconds since the render. The stored copy keeps
  the render time in a private header, and a hit removes it. Do not use the Cache API's own `age`,
  because Cloudflare does not document it for `cache.match`.
- In Workers traces, the `app.request` span copies the header value to `app.edge_html_cache`. The
  cache read runs in the child span `app.edge_html_cache.lookup`.

**What the cache stores:** the full page after `withHtmlAgentDiscovery` and after the metadata
stamp. A hit has the same discovery relations, Early Hints `Link` header, and `Vary` as a miss.
The body streams (Suspense), so the write goes through `ctx.waitUntil` and the visitor does not
wait. The cache writes only a `200` with a `text/html` content type, and only from a `GET`.

### The gate

The Worker decides every condition from the URL and the request headers, before the app runs:

| Condition | Why |
| --- | --- |
| Method `GET` or `HEAD` | A `HEAD` can read the copy. Only a `GET` writes one, because a `HEAD` answer has no body. |
| No query string | `?page=2`, `?_rsc=…`, and search pages each have their own answer. |
| No `AUTH_SESSION_PRESENT_COOKIE_NAME` cookie | This cookie is the only request signal that a page renders signed-in chrome. |
| No `RSC` / `Next-Url` / router headers | A client-side navigation asks the same URL for a flight payload, not a document. |
| `Accept` does not ask for Markdown | The Markdown branch of `worker-entrypoint.ts` answers first. |
| The path is a public page | `/`, `STATIC_PUBLIC_ROUTES`, and every path under `BLOG_BASE_PATH` and `DOCS_BASE_PATH`. |
| The path is not an OpenGraph card | A card and its page share a URL and differ only by `Accept`, which the key does not name. |
| `decideLocaleRoute` serves the request | The gate calls the same function as `src/proxy.ts`, with the same signals: path prefix, then locale cookie, then `Accept-Language`. A redirect decision is a miss. So `/es/blog` qualifies, and `/en/blog` and `/EN/blog` do not. With `LOCALE_DETECTION` off (i18n disabled), a stale cookie or a foreign `Accept-Language` does not force a miss. |
| The URL is the canonical spelling | The proxy also serves other spellings of a page (`//blog`, `/%62log`). A copy under one of those keys would survive every purge. |

The `decideLocaleRoute` row makes a bare path safe to store. A visitor who signals another served
locale bypasses the copy and gets the `307`. The gate and the proxy call the same function, so
they make the same decision.

### The purge

`purgeEdgeHtmlPages({ pathnames, subtreePathnames })` deletes the key of each pathname in every
locale of `ENABLED_LOCALES`. A subtree pathname also covers every stored page under it, and the
subtree `/` covers every stored page. The function returns the local delete count and the zone
outcome: `ok`, `failed`, `unconfigured`, or `none`. It does not throw.

Every CMS write calls it through `purgeCmsPages` in `src/lib/cms/cms-entry-page-purge.ts`. That
function sends one stored-HTML purge, then one `.md` purge. The selector
`selectCmsPagePurgeTargets` in the same file chooses the pages:

| Write | Pages it purges |
| --- | --- |
| An entry with a page | The page, and its listing as a subtree and as a `.md` prefix. |
| A navigation save, or an entry in a collection with a navigation | The navigation `basePath` as a subtree and as a `.md` prefix. Every page under it renders the sidebar. |
| The tag catalog scope | `CMS_TAGS_PAGE_PATH` as a subtree and as a `.md` prefix. |
| The site header scope, or the full CMS clear | The root subtree `/`. The site header scope adds no `.md` prefix (see "The site header" below). |

The local delete cannot match a prefix. So the selector also names each page it knows under those
subtrees: numbered blog list, tag, and author pages, every path of a navigation tree, and the page
of each published entry. The docs navigation also names the docs app routes in
`DOCS_EDGE_HTML_PATHNAMES`. If the read of the entry rows fails, the page step uses no rows, and the
root prefix and the TTL still apply. A write that moves a page away (a rename, a delete, a
navigation save) reads the old paths first and passes them as `knownPagePathnames`, because D1 no
longer names them after the write. `selectCmsPagePurgeReads` decides which reads a write needs. Both passes get
`knownPagePathnames`.

**Purge before you warm.** `warmCmsEntryPages` fetches the published page over the public
internet, so the warm goes through this cache like a visitor. If the purge ran after the warm, the
old copy would stay. So the entry purge runs inside `invalidateCmsEntries` in
`src/lib/cms/cms-cache-invalidation.ts`, as the page step of `runCmsCacheInvalidation`. It runs
after the cache tags drop and before the warm. It purges every affected slug, so a rename does not
leave the old one. `invalidateEntryAndCollection` is the one-entry form.

**A docs entry gets its path from the navigation tree**, because the docs collection has no
`previewUrl`. An entry delete cascades the navigation row away, so the delete reads the path first
(`getCmsNavigationEntryPaths`). These reads go to D1 directly: the cached tree filters by publish
status, so an unpublish would resolve no path. An import of `cms-navigation-repository.ts` there
would also make an import cycle.

**The listing subtree uses a key prefix.** The zone purge sends one `prefixes` request with
`<SITE_DOMAIN>/__edge-html/<build id><listing>` for each served locale. Cloudflare matches the raw
string, so the prefix covers the listing and every page under it. The local `cache.delete` cannot
match a prefix, so it deletes only the named pages. Without an API token, a page that no read
names (for example, a numbered page that a write just removed) stays for
`EDGE_HTML_CACHE_TTL_SECONDS` (300 s) in that data center. Every page stays that long in other data
centers. See "TTLs" below.

**The Cache API delete is per data center. The tag purge is global.** A `cache.delete` reaches only
the data center that ran it. With Smart Placement (`placement.mode: "smart"` in `wrangler.jsonc`)
the invocation runs at the placement location, so most stores and purges share one cache. For the
rest, `purgeEdgeHtmlPages` also purges the same pages zone-wide through `purgeZoneCacheTags` in
`src/lib/cloudflare-api.ts`.

**Purge by tag, not by URL.** Cloudflare cannot purge a URL that uses a custom cache key set by a
Worker. A `files:` purge would do nothing without an error. `storeEdgeHtmlPage` sets
`Cache-Tag: edge-html:<build id>:<served pathname>` on the stored copy, `restoreVisitorHeaders`
removes it on a hit, and the purge names the same tags. The tag builder and the key builder take
the same argument. The builder removes commas, because commas separate tags in the header.

Rules for the zone purge:

- It needs a `CLOUDFLARE_API_TOKEN` with `Cache Purge`. Without one, it reports `unconfigured`.
- Tags and prefixes go in separate requests. `src/lib/cloudflare-api.ts` splits them into chunks of
  100 (`ZONE_PURGE_TAGS_PER_REQUEST`, the Cloudflare limit per request).
- It does not throw, so a rate-limited zone cannot fail a publish. It reports `failed`.
- A CMS pass sends one `purgeEdgeHtmlPages` call, so one request per kind. A blog entry write sends
  only the prefix request, because its pages are under the listing.
- Cloudflare limits purge requests per account: 5 per minute on Free, 5 per second on Pro. The TTL
  bounds what does not get through: 1 hour with the zone purge, 300 s without.

### Admin purge actions

The admin system panel has four purge actions. Each one clears a different store:

| Action | Code | What it clears | When to use it |
| --- | --- | --- | --- |
| Purge Edge HTML Cache | `purgeEdgeHtmlCache` in `src/lib/admin/system-actions.ts`, `POST /api/admin/v1/system/edge-html-cache/purge` | The stored pages in `caches.default`: every public pathname in the sitemap, in every served locale, plus the root `/` as a subtree. With the zone purge, every stored page of this build in every data center. | After a var or secret change, because no CMS write purges the config that a page renders. After a rollback. |
| Purge Workers CDN Cache | `purgeWorkersCdnCache`, which calls `cache.purge` from `cloudflare:workers` | Only Workers Caching: the routes in "What the edge stores" below. Not a stored page and not a KV key. | After a change to one of those routes outside a CMS write. |
| Purge Vinext KV Cache | `purgeKvPageCaches` | The KV keys of the data cache and the Markdown twins. No edge copy. | When KV data is stale. |
| Purge Cloudflare CDN Cache | `purgeCloudflareCdnCache`, `POST /api/admin/v1/system/cloudflare-cdn-cache/purge` | `purge_everything` on `POST /zones/{zone_id}/purge_cache`, the same as the deploy workflow step. Every URL of the zone in every data center, stored pages included. Not Workers Static Assets (`/_next/static/*`), which keep their own cache. Not Workers Caching: Cloudflare states that no zone purge affects it. | When the other purges cannot name the stale content. Expect a traffic spike while every location refetches. |

Failure behavior:

- If the zone purge of *Purge Edge HTML Cache* fails or is not configured, the result is partial,
  not an error. The REST response has `zonePurge: "failed"` or `zonePurge: "unconfigured"`, and
  the panel shows a warning.
- *Purge Workers CDN Cache* refuses with `PRECONDITION_FAILED` when the runtime has no
  `cache.purge`, as in local development.
- *Purge Cloudflare CDN Cache* needs `Zone:Cache Purge:Purge` on `CLOUDFLARE_API_TOKEN`. Without a
  usable token and account id, the panel hides the card, and the REST operation refuses with
  `PRECONDITION_FAILED` and names what is missing.

**The zone id.** You do not configure it. `getWorkerZoneId` in `src/lib/cloudflare-api.ts` reads it
from `GET /accounts/{account_id}/workers/domains?hostname=<SITE_DOMAIN>`. This needs only the
account-scoped `Workers Scripts:Read` that the deploy token already has. The result is memoized
per isolate. A failed lookup is remembered for `WORKER_ZONE_LOOKUP_FAILURE_TTL_MS` (60 s), so each
stored page does not make another API call for the TTL check.

The deploy workflow's purge step does the same lookup for the host of `resolveDeployedSiteUrl` in
`scripts/utils/deploy-site-url.mjs`. Set `CLOUDFLARE_ZONE_ID` only to override the lookup. A deploy
without a custom domain (no site URL, or a `workers.dev` host) skips the purge with a warning. For
a custom domain, a refused lookup or a host with no match fails the step, because readers would
keep old pages.

### Other caches

- **Data.** Page reads use `"use cache"` with `setCacheScope` from `src/utils/cache.ts`. Vinext
  stores them in KV through `kvDataAdapter`. A CMS publish invalidates them by tag. A stored-page
  miss pays for these reads.
- **Markdown twins.** `src/lib/markdown-pages/serve-page.ts` converts a rendered page once and
  stores it in KV. A CMS publish or tag change purges these entries before its Workers Caching
  purge.
- **Machine responses.** The routes in "What the edge stores" below.

### Every handler registers the KV data cache

Vinext registers `kvDataAdapter` only inside its page handler (`registerConfiguredCacheAdapters`).
The queue, the cron, `/api/v1`, `/mcp`, `/api/admin/v1`, and `/mcp/admin` do not use that handler.
In an isolate that had served no page, a tag drop went to Vinext's in-memory handler, and KV kept
the old entries for their full TTL. This affected scheduled publishes, the delayed repurge, and
every CMS write through the API or MCP. We measured it on 2026-10-05 under `wrangler dev --local`:
a cron `cms.repurge-entries` job wrote no `__tag:` key to KV until a page request ran in that
isolate.

So every handler in `worker-entrypoint.ts` runs inside `runWithDataCache` from
`src/utils/data-cache-scope.ts`:

- It registers a lazy handler that calls the same generated `registerConfiguredCacheAdapters`, so
  a page request imports nothing more. If a page request runs first, Vinext's own registration
  wins, with the same KV handler.
- It runs the handler in Vinext's execution context. Vinext's `revalidateTag` gives its KV write to
  `waitUntil`, and that context keeps the write alive.
- `revalidateCacheTag` runs the call in a child context that catches the promise. So it waits for
  the write and throws its error. The CMS pipeline needs this: the page purge starts only after the
  tag markers are written.

The `cache` option is in `tools/vinext-cache-config.ts`, which `vite.config.ts` and the integration
runner share. `tests/integration/data-cache-registration.test.ts` runs a queued repurge and a
non-page fetch in a fresh isolate and reads the tag markers from KV. Check this again after a
Vinext upgrade.

### The data cache costs one KV read per tag

`kvDataAdapter` keeps one `__tag:` KV key per tag. Each `get` reads the entry, then the entry's
tags, then the implicit route tags: three sequential KV round trips for one cached read. We
measured these rules on a cold isolate in Asia:

- **Read fewer entries.** If a page always reads two values together, read them through one cached
  function with the union of their tags. Example: `getPublicNavigationLinks` in
  `src/lib/cms/public-navigation-links.ts` answers "does the blog have posts?" and "does the docs
  tree have a live page?" from one entry.
- **Keep the tag answers in memory.** `VINEXT_TAG_CACHE_TTL_MS` in `tools/vinext-cache-config.ts`
  sets `tagCacheTtlMs` to 60 s (the default is 5 s). A warm isolate then reads no tag keys for a
  minute.
- **Keep the hottest entry bodies in memory.** `memoForMs` in `src/utils/memo-for-ms.ts` sits
  between the React `cache` wrapper and the cached body of `getPublicNavigationLinks`,
  `resolveCurrentDocsPage`, and the docs navigation tree. A warm isolate serves that data with no
  KV get. Both windows come from `DATA_CACHE_MEMORY_TTL_MS` in `src/constants/data-cache.ts`.
  The memo stores a settled value, not the promise: a promise that another request's I/O resolves
  can hang or throw after that request ends. The memo drops a rejection, so one transient failure
  does not fill the window.
- **Read each entry once per render.** Vinext has no in-request dedupe for `"use cache"`
  (`vinext/dist/shims/cache-runtime.js`). So every public cached reader exports a React `cache`
  wrapper around its cached body:
  - Keep the wrapper and the body as two functions. A `"use cache"` directive and a `cache()`
    wrapper cannot share one function.
  - `cache` keys on argument identity. Pass primitives to the wrapper, and build any object
    argument inside it, so the KV key does not change.
  - Declare the wrapper **after** the function it wraps. The transform rewrites that declaration
    into a `const`, and a wrapper above it would read the temporal dead zone.
  - Outside a render (API, MCP, queue), `cache` passes the call through.

**A publish warms the pages it purged.** `warmCmsEntryPages` in `src/lib/cms/warm-cms-pages.ts`
runs at the end of `invalidateCmsEntries`, after the Workers Caching purge. So the editor save, the
internal admin API, and the queue timer all warm. It fetches the entry page, its listing page, and
the `.md` twin of each, in each locale the entry has. The delayed second purge can drop these
copies again.

- The fetches go through `runInBackground` (`waitUntil`, or a plain promise with no request
  scope). A publish does not wait for a warm, and a failed warm does not fail a publish.
- `MAX_WARM_URLS_PER_CALL` limits one call. An isolate-wide set of in-flight URLs limits an edit
  that invalidates many entries.
- Warming is off on localhost and in test mode. `global_fetch_strictly_public` sends every fetch
  to the public internet, so a loopback request does not arrive.

**The memory windows add up to 60 s of staleness.** A publish writes the `__tag:` keys at once. An
isolate that did not run the purge keeps its tag answers and entry bodies for up to 60 s. The
isolate that runs the purge drops its own copies:

- Every memoized reader builds its memo with `createNavigationMemo` in
  `src/lib/cms/navigation-memos.ts`, which registers the memo's clear.
- `runCmsCacheInvalidation` calls `clearNavigationMemos()` once, after the tag revalidation. A new
  reader needs no change to the invalidation.
- A memo with `dedupePerRequest` has one limit. React `cache` holds the promise that a request
  already read, so the clear reaches the next request, not a read in flight.
- The tags of a merged read must include all the tags of its parts. Otherwise a publish does not
  reach it.

Do not add `Vary: Accept-Language` or `Vary: Cookie` to bring page caching back to Workers Caching.
It compares header values verbatim, so each browser string becomes its own render, and a `Cookie`
key makes each signed-in visitor a variant. Use the stored page instead: the Worker reads those
signals, refuses the copy when they could change the answer, and keeps headers out of the key.

## What the edge stores

Each of these responses depends only on its URL, so a hit that skips the Worker is safe:

| Route | Policy | Set by |
| --- | --- | --- |
| Generated OpenGraph cards | `OG_IMAGE_CACHE_CONTROL` | The card route. `src/proxy.ts` writes no cookie on any response. |
| `/llms.txt`, `/docs/llms.txt` | `DOCS_LLMS_TXT_CACHE_CONTROL` | The route handler |
| `/api/docs/search` | `DOCS_SEARCH_CACHE_CONTROL` | The route handler |
| `/markdown/*` and `.md` twins | `CMS_MARKDOWN_CACHE_CONTROL`, `MARKDOWN_PAGE_CACHE_CONTROL` | `worker-entrypoint.ts` |
| `/sitemap.xml`, `/robots.txt` | `METADATA_ROUTE_EDGE_CACHE_CONTROL` | `worker-entrypoint.ts`, see below |
| OpenAPI document, API catalog | `STATIC_API_DOCUMENT_EDGE_CACHE_CONTROL` | Each producer |
| CMS images: `/api/cms-images/...` and the resized `/_next/image` copies | `CMS_IMAGE_CACHE_CONTROL` (`public, max-age=31536000, s-maxage=604800, immutable`) | The image route, and `optimizeCmsImage` in `src/lib/cms/optimize-cms-image.ts` |

Middleware must not add `Set-Cookie` to a card. Vinext sets any response with `Set-Cookie` from
middleware to `no-store, must-revalidate` and overwrites the route's `Cache-Control`. If you remove
the cookie afterwards, that policy stays, and every crawl renders the card again through satori and
resvg. `src/proxy.ts` writes no cookie at all.

The constants are in `src/constants/cache-control.ts`. `tests/e2e/cache-headers.test.ts` checks
each route against its constant.

The OpenAPI document and the API catalog change only on deploy, so they need no purge. Workers
Caching partitions its cache by Worker version, so each deploy starts with a cold cache
([Cloudflare docs](https://developers.cloudflare.com/workers/cache/purge/)). A zone purge does not
reach Workers Caching.

### Cache tags on the stored routes

A CMS purge reaches a stored response only by its tag. Each route builds its `Cache-Tag` header
with `formatCacheTagHeader` in `src/constants/cache-tags.ts`, which removes duplicates. A route
that reads no CMS data sends no tag, because only a deploy changes it.

Each CMS section has one tag list in `src/lib/cms/cms-section-cache-tags.ts`. The section's cached
loader passes it to `setCacheScope`, and the section's OG card and `.md` twin send the same list.
So one purge reaches all three.

| Route | Tags |
| --- | --- |
| Blog entry card | `blogEntryCacheTags`: `cmsEntry` of the blog slug |
| Docs card | `DOCS_NAVIGATION_CACHE_TAGS` (`cmsNavigation` and `cmsRedirect` of docs), plus `cmsEntry` of the docs slug when it resolves |
| Blog tag card | `CMS_TAGS_CACHE_TAGS` |
| Blog author card | `BLOG_COLLECTION_CACHE_TAGS` |
| Cards with static copy | None |
| `/api/docs/search` | `cmsSearchCollection` of docs |
| `/llms.txt`, `/markdown/*` | The tags of the reads behind the body |
| `.md` twin of an app page | `markdownPageCacheTags` in `src/lib/cms/cms-section-cache-tags.ts`, from the pathname |
| `/sitemap.xml` | `SITEMAP`, from `EDGE_CACHED_METADATA_ROUTE_TAGS` |
| CMS image and its resized copies | `cmsMedia` of the R2 key. A media delete and the R2 orphan sweep purge it. |

Keep each tag at or below `CACHE_TAG_MAX_LENGTH` (256 characters). Vinext's KV data cache ignores a
longer tag (`MAX_TAG_LENGTH` in `@vinext/cloudflare`), and the old data entry would stay live after
a purge. The builder in `src/constants/cache-tags.ts` percent-encodes each part. If the full tag is
too long, the builder uses the kind prefix and a short stable hash. The header, the KV
revalidation, and the purge call the same builder. Percent-encoding also removes the characters
that the data cache refuses (control characters, `\`, and `:`) and the comma.

A fallback card also has the tags of its section, because a later publish can make the same URL
resolve. `markdownPageCacheTags` gives a docs route `DOCS_NAVIGATION_CACHE_TAGS`, `/blog/tags` and
below `BLOG_TAG_PAGE_CACHE_TAGS`, and the other blog routes `BLOG_COLLECTION_CACHE_TAGS`. Other
pages get no tag.

### The CMS purge of Workers Caching

`revalidateCacheTag` drops only the KV data cache, and Vinext's CDN adapter is not configured. So
every CMS invalidation path calls `runCmsCacheInvalidation` in
`src/lib/cms/cms-cache-invalidation.ts` with one tag list. The paths are: an entry write, a
navigation save, a tag group change, the full CMS clear, and the admin search rebuild and clear.

Each store refills from the store before it, so each step waits for the one before it:

1. Drop the KV cache tags of the list, and clear the navigation memos.
2. Run the caller's page step, if there is one. It deletes the stored HTML pages, then the KV
   `.md` twins. The order of these two does not matter: a `.md` miss renders through the app
   (`nextAppHandler.fetch`), which reads KV and not the stored HTML page.
3. Send one Workers Caching purge with the same tag list, through `purgeWorkersCacheAfterWrite` in
   `src/lib/edge/purge-workers-cache-after-write.ts`, and wait for it.

After that, `invalidateCmsEntries` starts the warm.

| Path | Page step (`purgeCmsPages`) |
| --- | --- |
| Entry write (`invalidateCmsEntries`) | The stored HTML of each entry and of its listing subtree, then the `.md` twins under each listing. For a collection with a navigation, also the navigation subtree (`/docs`), HTML and `.md`. If the write changed a publish state and can change a header link, also the site header scope. |
| Entry delete (`invalidateDeletedCmsEntry`) | The same as an entry write. `deleteCmsEntry` reads the navigation path before the delete cascades the navigation row away. |
| Navigation save (`invalidateCmsNavigationCaches`) | The navigation subtree, HTML and `.md`. A docs navigation save that adds or removes pages also adds the site header scope. |
| Tag group change (`invalidateCmsTagGroupCaches`) | The entry step for each affected entry, plus `CMS_TAGS_PAGE_PATH` as a subtree, HTML and `.md`. A new tag with no entry still purges `/blog/tags`. The write sets `entryChange: "tags"`, so the KV drop keeps the collection counts, navigation, redirects, and search of those entries. |
| Full CMS clear (`invalidateAllCmsCaches`) | The root subtree: every stored page and every `.md` twin. For the local delete, also the page of each published entry. |
| Admin search rebuild and clear | None. |

**The site header.** The header shows the blog link only while a post is published, and the docs
link only while the docs tree has a live page. The two flags, `hasBlogPosts` and `hasDocsPages`,
come from one cached read, `getPublicNavigationLinks`, tagged `SITE_HEADER_CACHE_TAGS` from
`src/lib/cms/cms-invalidation-scopes.ts`. The site header scope drops those tags and purges the
root subtree. One prefix is enough: the key space `<SITE_DOMAIN>/__edge-html/<build id>/` holds
only public pages, and each one renders the header. A `.md` twin converts only `<main>`, and the
header is outside it, so this scope purges no `.md` twin.

Only a change to the set of live items can change a flag. So a write adds the site header scope
only when it moved an entry into or out of the published state (`getPublishStateChange`), or a
navigation save added or removed a page (`selectNavigationPageChange`). `mayHeaderLinkFlip` then
decides from a fresh D1 count after the write. A failed count adds the scope, so the selector never
misses a change but can purge when it is not necessary.

Each path sends one purge, with at most 100 tags per `cache.purge` call. A write that changes many
entries (for example, a media update) calls `invalidateCmsEntries` once with all of them. The purge
does not throw. A failure leaves the stored copy to its TTL and does not fail the write. Before a
purge, `purgeWorkersCacheTags` drops and logs each tag longer than `CACHE_TAG_MAX_LENGTH`, because
Cloudflare refuses the full chunk for one bad tag.

**A short stale window stays.** KV is eventually consistent. A write can take about 60 s to reach
all data centers, and a read can come from the KV read cache. An isolate also keeps its tag answers
for 60 s. So a request in another data center, just after the purge, can read old KV data and store
it at the edge. The warm can do the same: in production, it stored an old `/blog.md` for its full
hour.

**So every CMS write sends a delayed second purge.** After the first purge and the warm, each path
in the table above queues one `cms.repurge-entries` job on `SCHEDULER_QUEUE`:

- `delaySeconds` is `CMS_REPURGE_DELAY_SECONDS` in `src/lib/cms/cms-cache-invalidation.ts`: the KV
  propagation window (60 s) plus `DATA_CACHE_MEMORY_TTL_MS` (60 s). An isolate can read an old tag
  answer just before propagation ends and then keep it in memory.
- The message has only the target of the write: entry slugs (at most 25), `knownPagePathnames`
  (at most 10), navigation keys, and scope names. A deleted or renamed entry has no row to load,
  so the slug goes on the message. A path longer than `CMS_REPURGE_PATHNAME_MAX_LENGTH` stays off
  the message, and the subtree prefix and the TTL still apply.
- The consumer calls `repurgeCmsCaches`, which runs the same `runCmsCacheInvalidation` for the same
  target. It does not compute the header decision again: the scope on the message repeats it.
- It does not warm, because the warm can store the old copy. The next visitor renders from fresh
  data.
- It does not queue another job, so it cannot loop.
- A queue failure is logged and does not fail the write.
- If the zone purge or the Workers Caching purge of the delayed pass fails, the job throws, and the
  queue retries it up to `max_retries` in `wrangler.jsonc`. An `unconfigured` purge does not throw,
  because a retry cannot fix it.

**Every handler can purge.** `cache.purge` is on the execution context of every handler, so the
queue consumer that runs a scheduled publish calls it directly
(<https://developers.cloudflare.com/workers/cache/purge/>). Workers Caching purges only the cache of
the entrypoint that calls `cache.purge`. The `fetch` and `queue` handlers are both in the default
export of `worker-entrypoint.ts`, so a queue purge drops the copies that `fetch` stored. Do not move
a handler to a named `WorkerEntrypoint`: it would purge its own, empty cache.

The local runtime has no `cache.purge`. There the purge reports `skipped_unavailable`, and no local
test can prove a purge.

**Spans:**

- `app.cms.cdn_purge` records `app.cms.tag_count` and `app.cms.outcome`: `ok`, `failed`, or
  `skipped_unavailable`. A throw also records a span exception.
- `app.cms.invalidate` records `app.cms.pass` (`initial` or `delayed`), `app.cms.scopes`,
  `app.cms.navigation` (a sorted list, or `none`), and `app.cms.edge_html.zone_purge`.
  `app.cms.collection` is `none` for a target with no entry. The initial pass also records
  `app.cms.repurge.outcome`: `scheduled` or `failed`.

**Verify the purge in production:**

1. Publish a CMS entry from the editor, and schedule a publish of another one.
2. For each, find the `app.cms.cdn_purge` span. It must show `ok`, with a `tag_count` above 0. The
   scheduled span is in the trace of the `app.queue` span.
3. If production shows `skipped_unavailable`, the handler had no `cache.purge`, and the TTL of each
   route bounds the staleness.

`observability.traces.head_sampling_rate` in `wrangler.jsonc` samples traces, so one publish can
have no trace. To check, raise the rate in the Worker settings. The next deploy resets it.

## TTLs

A purge refreshes most copies. The TTL bounds what no purge reaches: a failed purge, a change that
no CMS write makes, and the copies in other data centers when there is no zone purge. Choose each
TTL from that bound.

`runCmsCacheInvalidation` returns one `CmsCachePurgeOutcome` (`src/constants/cache-purge.ts`): the
status of the zone purge and of the Workers Caching purge, each `ok`, `failed`, or `unconfigured`.
How each caller reports it:

- A CMS server action wraps its body in `withCmsCachePurgeReport`
  (`src/lib/cms/cms-cache-purge-report.ts`). It adds the outcome as `cachePurge` to the result, and
  the editor shows a warning toast.
- The media delete reports its Workers Caching purge in the same field.
- The system panel shows a failed purge as a partial result.
- The API and MCP writes only log a failure.

| Layer | TTL | What purges it | What only the TTL bounds |
| --- | --- | --- | --- |
| Stored HTML page, zone purge configured | 1 h (`EDGE_HTML_CACHE_ZONE_PURGED_CACHE_CONTROL`) | Every CMS write: local delete and zone purge by tag and prefix, then the delayed repurge | A failed purge, a var or secret change (the build id does not change), the GitHub star count, the copyright year |
| Stored HTML page, no zone purge | 300 s (`EDGE_HTML_CACHE_TTL_SECONDS`) | The local delete only | Every copy in another data center |
| KV data cache, CMS reads | 8 h (`CMS_DATA_CACHE_TTL`) | KV tag drop of every CMS write, and again in the delayed repurge | A failed tag drop |
| KV data cache, GitHub stars | 1 h | None | The count, and a failed fetch (`null`) |
| In-isolate memo and tag answers | 60 s (`DATA_CACHE_MEMORY_TTL_MS`) | The isolate that runs the purge | Other isolates. The repurge delay depends on it, so do not raise it. |
| KV `.md` twin | 1 h (`MARKDOWN_PAGE_CACHE_TTL_SECONDS`) | KV delete of every CMS write. The key has the build id. | App pages render config and the star count in `<main>` |
| Workers Caching: `.md`, `/markdown/*`, `/llms.txt`, sitemap | 1 h, stale 1 day | Workers Caching tag purge (needs no token) | The refill reads the KV data cache, so it is as fresh as that |
| Workers Caching: docs search | 300 s, stale 1 h | The search tag | Same as above |
| Workers Caching: OG cards | 1 day, stale 7 days. Browser 1 h. | Section tags | Browser copies |
| Workers Caching: OpenAPI document, API catalog | 7 days, stale 1 day | None. Each Worker version, including a var or secret change, starts a cold cache. | Nothing |
| Workers Caching: CMS images | 7 days at the edge. Browser 1 year. | Media delete and the R2 orphan sweep, by `cmsMedia` tag | A failed delete purge. Browser copies. |

Rules:

- A layer whose content changes only on deploy can have a long TTL. Its key or its cache must
  change with the version.
- A `stale-while-revalidate` window adds to the worst case of a failed purge. Do not raise one.
- No purge reaches a browser. Do not raise a browser `max-age` on content that can change.
- `storeEdgeHtmlPage` uses the long TTL only when `isZonePurgeConfigured` returns true. It asks
  inside `waitUntil`, so the lookup does not delay the visitor. Without the zone purge, a CMS write
  reaches only one data center, so the copy keeps the 300 s TTL that the admin warnings state.
- After a rollback inside the TTL, visitors get copies stored under the older build id, which miss
  the CMS writes since. Run *Purge Edge HTML Cache* after a rollback.

## Early Hints

The edge does not store a rendered page, but it does store the page's `Link` header. Cloudflare
remembers the preload relations on a `200 text/html` response and sends them as a `103 Early Hints`
response to the next request for that URL. The browser then fetches the critical assets while the
Worker answers.

`withHtmlAgentDiscovery` in `worker-entrypoint.ts` adds those values and the discovery relations in
one header. It sends them only on a `200` answer to a `GET`. An error page or a `HEAD` probe would
teach the edge the wrong hint for that URL. Machine routes, `.md` twins, and redirects do not get
them.

What it sends, from `src/lib/assets/critical-preload-links.ts`:

| Value | Asset | Read from |
| --- | --- | --- |
| `<url>; rel="preload"; as="style"` | The stylesheet every page loads | The RSC assets manifest, under `src/components/root-shell.tsx` |
| `<url>; rel="modulepreload"` | The client bootstrap chunks (rolldown runtime, React framework, Vinext runtime) | `getPagesClientAssets()` from `vinext/server/pages-client-assets` |

The client build hashes both names, so read them from the build. Do not hard-code one. The list
resolves once per isolate through `lazyValue`, and its module loads by `await import()`, so it adds
nothing to startup.

**Turn on the zone setting.** Cloudflare sends the 103 only when Early Hints is on for the zone,
under **Speed > Optimization > Content Optimization** in the dashboard. No header, `wrangler.jsonc`
entry, or code can turn it on.

## CMS image optimization

The Worker sends CMS sources at `/_next/image` through the CMS image route. That route validates
the R2 path and applies its rate limit. Vinext still validates widths, quality, and content types,
and sets its image cache and security headers. This path needs its own source reader, because the
default optimizer reads only `ASSETS`. Other images go through the configured Vinext adapter.

## Metadata routes do not get a timer

`sitemap.xml` and `robots.txt` are metadata routes, not pages, so `export const revalidate` has no
effect on them. Vinext gives every metadata route `public, max-age=0, must-revalidate`
(`vinext/dist/server/metadata-route-response.js`). Its ISR cache turns on only when the route's
default export has a `"use cache"` directive. Ours is a small `await import()` wrapper, to keep
startup fast, so that cache does not turn on.

So `worker-entrypoint.ts` sets the edge policy from `METADATA_ROUTE_EDGE_CACHE_CONTROL` and
`EDGE_CACHED_METADATA_ROUTE_TAGS` in `src/constants/cache-control.ts`. The sitemap also has its
`sitemap` cache tag. A CMS publish purges the edge copy through the Workers Caching purge, so the
hour is only a fallback. Check this again after a Vinext upgrade.

## Workers Caching is configuration

`wrangler.jsonc` turns on Workers Caching with `"cache": { "enabled": true }`. The feature needs
Wrangler 4.69.0 or later. `package.json` pins a later version.

Only `src/lib/edge/edge-html-cache.ts` calls the Cache API, and it is the inner layer. The outer
layer stores the routes in "What the edge stores", and no code puts them there: the response headers
alone control it. Do not conclude from a search for `caches.default` that those routes are
uncached.

Zone Cache Rules, Page Rules, and cache level settings do not change Workers Caching. Only the
response headers configure it:

| Response header | What Workers Caching does |
| --- | --- |
| `cache-control: public, s-maxage=…` | Stores the response and serves it until the TTL ends. |
| `cache-control: no-store` or `private` | Does not store the response, and reports `Cf-Cache-Status: BYPASS`. It also drops the entry that already exists for that key. See the measurement below. |
| `vary: accept` | Stores one variant per distinct value of the listed request header (RFC 9110/9111). It compares values verbatim, with no normalization. |
| `cache-tag: …` | Sets the purge identity. All variants of one URL must have the same tags, or purges are inconsistent. |

### An uncacheable response drops every variant

The Cloudflare docs say that a `no-store` response is not stored. They do not say what happens to
the entry that is already there. We measured it on `/docs/mcp` on the deployed site, while pages
were still stored:

- **A cacheable variant miss evicts nothing.** Prime the browser `Accept` variant (HIT). Request
  with `Accept: application/x-test` (MISS, then HIT). Request with the browser `Accept` again:
  still **HIT**. Both variants stay.
- **An uncacheable response evicts all variants.** Request with `Accept: text/markdown`, which
  returned a `no-store` 303 (`cf-cache-status: BYPASS`). The browser variant and the `x-test`
  variant are then both **MISS**.

So one request without auth, with one header, removed the stored copy for every visitor in that
data center. Pages are no longer stored there, but the `.md` twins and the other routes above are,
and the same rule applies to them. This is also why the stored page uses a synthetic key: on the
page's own URL, one signed-in visitor or one `no-store` answer would drop the copy.

So `MARKDOWN_NEGOTIATION_CACHE_CONTROL` in `src/constants/cache-control.ts` is
`public, max-age=0, s-maxage=…`, not `no-store`. A stored 303 becomes its own variant next to the
HTML and does not invalidate it. `max-age=0` keeps it out of private browser caches, so a client
that once asked for Markdown does not keep redirecting itself. On 2026-10-01 the live site answered
the 303 with `cf-cache-status: HIT`.

This is safe because the variant key is the exact `Accept` string, and
`prefersMarkdownRepresentation` reads the same string. Two requests with the same variant key always
get the same answer from the Worker. So a stored 303 reaches only a caller who would get that 303
live. A browser `Accept` string does not contain `text/markdown`.

### Known gaps

- **Purge skew.** A `.md` twin has the tags of `markdownPageCacheTags`, but the edge builds the 303
  before any render, so the 303 variant has no tag. A tag purge can leave it. The redirect target
  depends only on the pathname, so a CMS publish cannot make a stale 303 wrong. Only the removal of
  a page from the Markdown allowlist can. Then the agent gets a 404 from the `.md`, not wrong
  content, for at most the TTL.
- **Variant fan-out.** `withHtmlDiscoveryLinkHeader` (`src/lib/markdown-pages/discovery-links.ts`)
  puts `vary: accept` on every HTML page that has a `.md` twin. Workers Caching stores no page, so
  this header only informs a downstream cache. The inner layer does not fan out on it: its key is
  the pathname, and the gate keeps every `Accept`-dependent answer (Markdown, OpenGraph cards) out
  of that key.

Check this again after a Wrangler or Vinext upgrade.
