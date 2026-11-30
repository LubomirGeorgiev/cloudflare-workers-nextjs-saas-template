import "server-only";

import { Hono } from "hono";

import { ADMIN_API_TAGS } from "@/api/admin/openapi-document";
import { adminOperation } from "@/api/admin/operation";
import { apiValidator } from "@/api/middleware/problem-json";
import { jsonResponse } from "@/api/openapi";
import type { ApiEnv } from "@/api/types";
import {
  EDGE_HTML_CACHE_TTL_SECONDS,
  EDGE_HTML_CACHE_ZONE_PURGED_TTL_MINUTES,
} from "@/constants/cache-control";
import {
  clearCmsCache,
  clearSearchCache,
  purgeCloudflareCdnCache,
  purgeEdgeHtmlCache,
  purgeKvPageCaches,
  purgeWorkersCdnCache,
  rebuildSearchIndexes,
} from "@/lib/admin/system-actions";
import { v } from "@/lib/validation";
import {
  adminEdgeHtmlPurgeResultSchema,
  adminPurgeCountResultSchema,
  adminSystemActionResultSchema,
  adminSystemCollectionBodySchema,
  adminSystemPurgeConfirmBodySchema,
} from "@/schemas/api/admin.schema";

// Each handler calls one service function from `src/lib/admin/system-actions.ts`.

type SystemActionResponse = v.InferOutput<typeof adminSystemActionResultSchema>;

const COLLECTION_BODY_NOTE =
  "A JSON body is required. Send `{}` for every collection, or `{\"collection\":\"<slug>\"}` " +
  "for one. An unknown slug is an invalid field.";

const CONFIRM_BODY_NOTE =
  "This operation is destructive. Send the JSON body `{\"confirm\":true}`. Without it, the " +
  "request fails as an invalid field and nothing is purged.";

export const adminSystemRoutes = new Hono<ApiEnv>()
  .post(
    "/system/search-index/rebuild",
    ...adminOperation({
      operationId: "adminRebuildSearchIndex",
      tags: [ADMIN_API_TAGS.system],
      summary: "Rebuild the CMS search index",
      description:
        "Rebuilds the full-text search rows of a CMS collection from its published entries, then " +
        "clears its cached search results. Use it after a bulk import, or when search results are " +
        "stale or missing. Omit `collection` to rebuild every collection with search enabled. " +
        "Fails for a collection with search disabled, or when no collection has search enabled. " +
        "The time grows with the number of entries. You can safely repeat it. " +
        COLLECTION_BODY_NOTE,
      scope: "admin:write",
      responses: {
        200: jsonResponse({
          description: "What was rebuilt.",
          schema: adminSystemActionResultSchema,
        }),
      },
    }),
    apiValidator("json", adminSystemCollectionBodySchema),
    async (c) => {
      const { collection } = c.req.valid("json");
      const result = await rebuildSearchIndexes(collection);

      return c.json({ message: result.message } satisfies SystemActionResponse);
    },
  )
  .post(
    "/system/search-cache/clear",
    ...adminOperation({
      operationId: "adminClearSearchCache",
      tags: [ADMIN_API_TAGS.system],
      summary: "Clear the CMS search result cache",
      description:
        "Clears the cached search results of a CMS collection. The next query reads the search " +
        "index. The index does not change. If the index is wrong, call adminRebuildSearchIndex. " +
        "Omit `collection` to clear every collection. Fails for a collection with search " +
        "disabled. " +
        COLLECTION_BODY_NOTE,
      scope: "admin:write",
      responses: {
        200: jsonResponse({
          description: "What was cleared.",
          schema: adminSystemActionResultSchema,
        }),
      },
    }),
    apiValidator("json", adminSystemCollectionBodySchema),
    async (c) => {
      const { collection } = c.req.valid("json");
      const result = await clearSearchCache(collection);

      return c.json({ message: result.message } satisfies SystemActionResponse);
    },
  )
  .post(
    "/system/cms-cache/clear",
    ...adminOperation({
      operationId: "adminClearCmsCache",
      tags: [ADMIN_API_TAGS.system],
      summary: "Clear every cached CMS read",
      description:
        "Clears the cache for every CMS entry, collection listing, navigation tree, redirect map, " +
        "and the cached search results. The next request reads the database. Takes no arguments. " +
        "Returns a message that says what ran. If a CDN purge fails, the message says so and the " +
        "status is still 200. Call it again to retry.",
      scope: "admin:write",
      responses: {
        200: jsonResponse({
          description: "What was cleared.",
          schema: adminSystemActionResultSchema,
        }),
      },
    }),
    async (c) => {
      const result = await clearCmsCache();

      return c.json({ message: result.message } satisfies SystemActionResponse);
    },
  )
  .post(
    "/system/kv-page-cache/purge",
    ...adminOperation({
      operationId: "adminPurgeKvPageCache",
      tags: [ADMIN_API_TAGS.system],
      summary: "Purge the KV page cache",
      description:
        "Deletes every rendered page that the Worker stores in KV: the Vinext page cache and the " +
        "Markdown copies of the public pages. The Worker renders each page again on its next " +
        "visit, which adds load. Returns `deletedKeyCount`, the number of keys deleted. It does " +
        "not purge CMS cache tags, the stored edge HTML pages, or Workers Caching. " +
        CONFIRM_BODY_NOTE,
      scope: "admin:write",
      responses: {
        200: jsonResponse({
          description: "How many cache keys were deleted.",
          schema: adminPurgeCountResultSchema,
        }),
      },
    }),
    apiValidator("json", adminSystemPurgeConfirmBodySchema),
    async (c) => {
      const result = await purgeKvPageCaches();

      return c.json({
        message: result.message,
        deletedKeyCount: result.deletedKeyCount,
      } satisfies v.InferOutput<typeof adminPurgeCountResultSchema>);
    },
  )
  .post(
    "/system/cdn-cache/purge",
    ...adminOperation({
      operationId: "adminPurgeCdnCache",
      tags: [ADMIN_API_TAGS.system],
      summary: "Purge the Workers CDN cache",
      description:
        "Purges all of this zone's Workers Caching, for every URL. This includes the sitemap, " +
        "robots.txt, llms.txt, OpenGraph images, `/markdown/*` and the `.md` pages, docs search " +
        "responses, and the OpenAPI document. You cannot purge a single path. The stored HTML " +
        "pages (see adminPurgeEdgeHtmlCache) and KV do not change. Expect a traffic spike to the " +
        "Worker on a busy site. Returns `PRECONDITION_FAILED` when this purge is not available, as " +
        "in local development. Returns a server error with the reason when Cloudflare rejects the " +
        "purge. " +
        CONFIRM_BODY_NOTE,
      scope: "admin:write",
      responses: {
        200: jsonResponse({
          description: "What was purged.",
          schema: adminSystemActionResultSchema,
        }),
      },
    }),
    apiValidator("json", adminSystemPurgeConfirmBodySchema),
    async (c) => {
      const result = await purgeWorkersCdnCache();

      return c.json({ message: result.message } satisfies SystemActionResponse);
    },
  )
  .post(
    "/system/edge-html-cache/purge",
    ...adminOperation({
      operationId: "adminPurgeEdgeHtmlCache",
      tags: [ADMIN_API_TAGS.system],
      summary: "Purge the stored edge HTML pages",
      description:
        "Deletes the stored anonymous copies of the public HTML pages from the Cloudflare Cache " +
        "API. This covers the pages in the sitemap (static routes, blog pages, published CMS " +
        "entries, and docs) in every locale. The Cache API is per data center, so this clears " +
        "the data center that runs the request. If the zone purge is set up, it also purges the " +
        "pages in all other data centers. If not, copies elsewhere expire within " +
        `${EDGE_HTML_CACHE_TTL_SECONDS} seconds. The KV page cache and Workers Caching do not ` +
        "change. Returns:\n" +
        "- `deletedKeyCount`: the number of stored pages deleted here.\n" +
        "- `zonePurge`: the result for other data centers. `ok`, `unconfigured` (no zone purge " +
        "set up), `none` (nothing to purge), or `failed` (Cloudflare rejected it).\n\n" +
        "A `failed` zone purge still returns 200. Other data centers keep old copies for up to " +
        `${EDGE_HTML_CACHE_ZONE_PURGED_TTL_MINUTES} minutes. Retry later. ` +
        CONFIRM_BODY_NOTE,
      scope: "admin:write",
      responses: {
        200: jsonResponse({
          description: "How many stored pages were deleted, and the zone-wide result.",
          schema: adminEdgeHtmlPurgeResultSchema,
        }),
      },
    }),
    apiValidator("json", adminSystemPurgeConfirmBodySchema),
    async (c) => {
      const result = await purgeEdgeHtmlCache();

      return c.json({
        message: result.message,
        deletedKeyCount: result.deletedKeyCount,
        zonePurge: result.zonePurge,
      } satisfies v.InferOutput<typeof adminEdgeHtmlPurgeResultSchema>);
    },
  )
  .post(
    "/system/cloudflare-cdn-cache/purge",
    ...adminOperation({
      operationId: "adminPurgeCloudflareCdnCache",
      tags: [ADMIN_API_TAGS.system],
      summary: "Purge the full Cloudflare CDN cache",
      description:
        "Purges the full Cloudflare zone cache in all data centers, for every URL the Worker " +
        "serves. This is the same purge that the deploy workflow runs after a release. Static " +
        "asset files, such as `/_next/static/*`, keep their own cache, and so do responses in " +
        "Workers Caching (use adminPurgeCdnCache for those). You cannot purge a single " +
        "path. Expect a traffic spike and slower first responses on a busy site. Returns " +
        "`PRECONDITION_FAILED` when the Worker has no purge credential. It needs a " +
        "`CLOUDFLARE_API_TOKEN` with the Cache Purge permission, plus a `CLOUDFLARE_ACCOUNT_ID` " +
        "or a `CLOUDFLARE_ZONE_ID`. Returns a server error with the reason when Cloudflare " +
        "rejects the purge. " +
        CONFIRM_BODY_NOTE,
      scope: "admin:write",
      responses: {
        200: jsonResponse({
          description: "What was purged.",
          schema: adminSystemActionResultSchema,
        }),
      },
    }),
    apiValidator("json", adminSystemPurgeConfirmBodySchema),
    async (c) => {
      const result = await purgeCloudflareCdnCache();

      return c.json({ message: result.message } satisfies SystemActionResponse);
    },
  );
