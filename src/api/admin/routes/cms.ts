import "server-only";

import { Hono } from "hono";

import { ADMIN_API_TAGS } from "@/api/admin/openapi-document";
import { adminOperation } from "@/api/admin/operation";
import { apiValidator } from "@/api/middleware/problem-json";
import { jsonResponse } from "@/api/openapi";
import type { ApiEnv } from "@/api/types";
import { ActionError } from "@/lib/action-error";
import { listAdminCmsEntries } from "@/lib/admin/cms";
import { requirePrincipal } from "@/lib/api/principal";
import { withCmsCachePurgeReport } from "@/lib/cms/cms-cache-purge-report";
import { getCmsImagePublicUrl } from "@/lib/cms/cms-images";
import { deleteCmsMedia, listCmsMedia, updateCmsMedia } from "@/lib/cms/cms-media";
import {
  createCmsEntry,
  deleteCmsEntry,
  getCmsEntryById,
  updateCmsEntry,
  type CmsEntryWithTagIds,
} from "@/lib/cms/entry";
import { publishCmsEntryNow } from "@/lib/cms/entry/publishing";
import { createCmsTag, deleteCmsTag, getFreshCmsTags, updateCmsTag } from "@/lib/cms/tags";
import { v } from "@/lib/validation";
import type { CmsEntry, CmsMedia, CmsTag } from "@/db/schema";
import {
  adminCmsDeleteResultSchema,
  adminCmsEntryDetailSchema,
  adminCmsEntryIdParamSchema,
  adminCmsEntryListSchema,
  adminCmsEntrySchema,
  adminCmsEntryWriteSchema,
  adminCmsMediaIdParamSchema,
  adminCmsMediaListSchema,
  adminCmsMediaSchema,
  adminCmsMediaWriteSchema,
  adminCmsPublishedEntrySchema,
  adminCmsTagIdParamSchema,
  adminCmsTagListSchema,
  adminCmsTagSchema,
  adminCmsTagWriteSchema,
  adminListCmsEntriesQuerySchema,
  adminListCmsMediaQuerySchema,
  adminUpdateCmsEntryBodySchema,
  adminUpdateCmsMediaBodySchema,
  adminUpdateCmsTagBodySchema,
} from "@/schemas/api/admin-cms.schema";
import { createCmsEntrySchema } from "@/schemas/cms-entry.schema";
import { createCmsTagActionSchema } from "@/schemas/cms-tag.schema";

// Each write runs in `withCmsCachePurgeReport` like the panel actions. App Router `revalidatePath`
// has no request scope here, so it stays in the actions.
export const adminCmsRoutes = new Hono<ApiEnv>()
  .get(
    "/cms/entries",
    ...adminOperation({
      operationId: "adminListCmsEntries",
      tags: [ADMIN_API_TAGS.cms],
      summary: "List CMS entries in a collection",
      description:
        "Lists the entries of one CMS collection in every status and locale, including drafts, " +
        "scheduled, and archived entries. Reads the database, not the public cache, so recent " +
        "edits show at once.",
      scope: "admin:read",
      responses: {
        200: jsonResponse({ description: "A page of CMS entries.", schema: adminCmsEntryListSchema }),
      },
    }),
    apiValidator("query", adminListCmsEntriesQuerySchema),
    async (c) => {
      const { collection, page, pageSize } = c.req.valid("query");
      const result = await listAdminCmsEntries({
        collectionSlug: collection,
        page,
        pageSize,
      });

      return c.json({
        ...result,
        entries: result.entries.map(toCmsEntryResponse),
      } satisfies v.InferOutput<typeof adminCmsEntryListSchema>);
    },
  )
  .post(
    "/cms/entries/:entryId/publish",
    ...adminOperation({
      operationId: "adminPublishCmsEntry",
      tags: [ADMIN_API_TAGS.cms],
      summary: "Publish a CMS entry",
      description:
        "Sets an entry's status to `published`, and sets `publishedAt` if it is empty. The entry " +
        "shows on the public site, and its cached pages are purged. Returns the entry. An entry " +
        "that is already published comes back unchanged, so you can retry safely.",
      scope: "admin:write",
      responses: {
        200: jsonResponse({ description: "The published entry.", schema: adminCmsPublishedEntrySchema }),
      },
    }),
    apiValidator("param", adminCmsEntryIdParamSchema),
    async (c) => {
      const { entryId } = c.req.valid("param");
      const published = await withCmsCachePurgeReport(async () => {
        const updated = await publishCmsEntryNow({ entryId });

        if (!updated) {
          throw new ActionError("NOT_FOUND", "CMS entry not found");
        }

        return toCmsEntryResponse(updated);
      });

      return c.json(published);
    },
  )
  .get(
    "/cms/entries/:entryId",
    ...adminOperation({
      operationId: "adminGetCmsEntry",
      tags: [ADMIN_API_TAGS.cms],
      summary: "Get a CMS entry",
      description:
        "Returns one CMS entry in any status, with its full `content` (a TipTap JSON document), " +
        "its collection `fields`, and its tag ids. Read it before `adminUpdateCmsEntry`, so you " +
        "change the current content. Reads the database, not the public cache.",
      scope: "admin:read",
      responses: {
        200: jsonResponse({ description: "The entry.", schema: adminCmsEntryDetailSchema }),
      },
    }),
    apiValidator("param", adminCmsEntryIdParamSchema),
    async (c) => {
      const entry = await getCmsEntryById({ id: c.req.valid("param").entryId, includeRelations: { tags: true } });

      if (!entry) {
        throw new ActionError("NOT_FOUND", "CMS entry not found");
      }

      return c.json(toCmsEntryDetailResponse({ ...entry, tagIds: (entry.tags ?? []).map(({ tag }) => tag.id) }));
    },
  )
  .post(
    "/cms/entries",
    ...adminOperation({
      operationId: "adminCreateCmsEntry",
      tags: [ADMIN_API_TAGS.cms],
      summary: "Create a CMS entry",
      description:
        "Creates an entry in the default locale of one collection, with the same rules as the " +
        "admin editor. Rules:\n" +
        "- `content` is a TipTap JSON document, for example `{\"type\":\"doc\",\"content\":[]}`.\n" +
        "- `fields` must match the collection's field rules. Send `{}` when it has none.\n" +
        "- `status` defaults to `draft`. For `scheduled`, send a future `publishedAt` (ISO 8601). " +
        "A future `publishedAt` needs `scheduled`.\n" +
        "- An empty `seoDescription` is written by AI from the content when AI is available.\n" +
        "- `tagIds` come from `adminListCmsTags`, and `featuredImageId` from `adminListCmsMedia`.\n" +
        "- A slug that the collection already has returns `CONFLICT`.\n\n" +
        "A published entry shows on the public site at once, and its cached pages are purged. " +
        "Returns the entry.",
      scope: "admin:write",
      responses: {
        201: jsonResponse({ description: "The created entry.", schema: adminCmsEntryWriteSchema }),
      },
    }),
    apiValidator("json", createCmsEntrySchema),
    async (c) => {
      const input = c.req.valid("json");
      const created = await withCmsCachePurgeReport(async () => toCmsEntryDetailResponse(
        await createCmsEntry({
          ...input,
          collectionSlug: input.collection,
          createdBy: requirePrincipal().userId,
        })
      ));

      return c.json(created, 201);
    },
  )
  .patch(
    "/cms/entries/:entryId",
    ...adminOperation({
      operationId: "adminUpdateCmsEntry",
      tags: [ADMIN_API_TAGS.cms],
      summary: "Change a CMS entry",
      description:
        "Changes the fields you send and keeps the rest, with the same rules as " +
        "`adminCreateCmsEntry`. Rules:\n" +
        "- `content` replaces the whole document. Read the entry with `adminGetCmsEntry` first.\n" +
        "- `tagIds` replaces the whole tag list. `featuredImageId: null` removes the image.\n" +
        "- A new `slug` moves every translation of the entry with it. A slug that another entry " +
        "has returns `CONFLICT`.\n" +
        "- Each change saves a version in the entry history.\n\n" +
        "The cached pages of the entry are purged, under the old and the new slug. Returns the " +
        "entry as saved. Returns 404 for an unknown entry.",
      scope: "admin:write",
      responses: {
        200: jsonResponse({ description: "The entry as saved.", schema: adminCmsEntryWriteSchema }),
      },
    }),
    apiValidator("param", adminCmsEntryIdParamSchema),
    apiValidator("json", adminUpdateCmsEntryBodySchema),
    async (c) => {
      const { entryId } = c.req.valid("param");
      const updated = await withCmsCachePurgeReport(async () => {
        const entry = await updateCmsEntry({ ...c.req.valid("json"), id: entryId });

        if (!entry) {
          throw new ActionError("NOT_FOUND", "CMS entry not found");
        }

        return toCmsEntryDetailResponse(entry);
      });

      return c.json(updated);
    },
  )
  .delete(
    "/cms/entries/:entryId",
    ...adminOperation({
      operationId: "adminDeleteCmsEntry",
      tags: [ADMIN_API_TAGS.cms],
      summary: "Delete a CMS entry",
      description:
        "Permanently deletes an entry and purges its cached pages. When the entry is in the " +
        "default locale, all its translations and its navigation item go too. When it is a " +
        "translation, only that locale goes. Returns 404 for an unknown entry.",
      scope: "admin:write",
      responses: {
        200: jsonResponse({ description: "The entry was deleted.", schema: adminCmsDeleteResultSchema }),
      },
    }),
    apiValidator("param", adminCmsEntryIdParamSchema),
    async (c) => {
      const { entryId } = c.req.valid("param");

      return c.json(await withCmsCachePurgeReport(async () => {
        await deleteCmsEntry({ id: entryId });

        return { success: true as const };
      }));
    },
  )
  .get(
    "/cms/media",
    ...adminOperation({
      operationId: "adminListCmsMedia",
      tags: [ADMIN_API_TAGS.cms],
      summary: "List CMS media",
      description:
        "Lists the uploaded CMS images, newest first. `usageCount` is the number of entries " +
        "that show the image. `url` is the path to put in the `src` of an image node in entry " +
        "`content`. Use `id` as an entry's `featuredImageId`. Upload images in the admin panel.",
      scope: "admin:read",
      responses: {
        200: jsonResponse({ description: "A page of media.", schema: adminCmsMediaListSchema }),
      },
    }),
    apiValidator("query", adminListCmsMediaQuerySchema),
    async (c) => {
      const { page, pageSize } = c.req.valid("query");
      const { media, total } = await listCmsMedia({ page, limit: pageSize });

      return c.json({
        media: media.map((item) => ({ ...toCmsMediaResponse(item), usageCount: item.usageCount })),
        totalCount: total,
        page,
        pageSize,
        totalPages: Math.ceil(total / pageSize),
      } satisfies v.InferOutput<typeof adminCmsMediaListSchema>);
    },
  )
  .patch(
    "/cms/media/:mediaId",
    ...adminOperation({
      operationId: "adminUpdateCmsMedia",
      tags: [ADMIN_API_TAGS.cms],
      summary: "Change a CMS image's alt text or size",
      description:
        "Changes the alt text, width, or height of an image, and keeps the fields you leave " +
        "out. An empty `alt` clears it. The change is also written into every entry that shows " +
        "the image, and their cached pages are purged. Returns the image. Returns 404 for an " +
        "unknown image.",
      scope: "admin:write",
      responses: {
        200: jsonResponse({ description: "The image as saved.", schema: adminCmsMediaWriteSchema }),
      },
    }),
    apiValidator("param", adminCmsMediaIdParamSchema),
    apiValidator("json", adminUpdateCmsMediaBodySchema),
    async (c) => {
      const input = { ...c.req.valid("json"), mediaId: c.req.valid("param").mediaId };

      return c.json(await withCmsCachePurgeReport(async () => toCmsMediaResponse(await updateCmsMedia(input))));
    },
  )
  .delete(
    "/cms/media/:mediaId",
    ...adminOperation({
      operationId: "adminDeleteCmsMedia",
      tags: [ADMIN_API_TAGS.cms],
      summary: "Delete a CMS image",
      description:
        "Permanently deletes an image that no entry uses, from the database, from storage, and " +
        "from the edge cache. An image that an entry shows returns `CONFLICT`: remove it from " +
        "those entries first. Returns 404 for an unknown image.",
      scope: "admin:write",
      responses: {
        200: jsonResponse({ description: "The image was deleted.", schema: adminCmsDeleteResultSchema }),
      },
    }),
    apiValidator("param", adminCmsMediaIdParamSchema),
    async (c) => {
      const { mediaId } = c.req.valid("param");

      return c.json(await withCmsCachePurgeReport(async () => {
        await deleteCmsMedia({ mediaId });

        return { success: true as const };
      }));
    },
  )
  .get(
    "/cms/tags",
    ...adminOperation({
      operationId: "adminListCmsTags",
      tags: [ADMIN_API_TAGS.cms],
      summary: "List CMS tags",
      description:
        "Lists every tag in the default locale, newest first. `entryCount` is the number of " +
        "entries with the tag, in any status. Use a tag's `id` in an entry's `tagIds`.",
      scope: "admin:read",
      responses: {
        200: jsonResponse({ description: "The tags.", schema: adminCmsTagListSchema }),
      },
    }),
    async (c) => {
      const tags = await getFreshCmsTags();

      return c.json({
        tags: tags.map((tag) => ({ ...toCmsTagResponse(tag), entryCount: Number(tag.entryCount) })),
      } satisfies v.InferOutput<typeof adminCmsTagListSchema>);
    },
  )
  .post(
    "/cms/tags",
    ...adminOperation({
      operationId: "adminCreateCmsTag",
      tags: [ADMIN_API_TAGS.cms],
      summary: "Create a CMS tag",
      description:
        "Creates a tag in the default locale. `slug` is the tag's URL part, and `color` is a " +
        "CSS color. A slug or a name that another tag has returns `CONFLICT`. Returns the tag.",
      scope: "admin:write",
      responses: {
        201: jsonResponse({ description: "The created tag.", schema: adminCmsTagWriteSchema }),
      },
    }),
    apiValidator("json", createCmsTagActionSchema),
    async (c) => {
      const input = { ...c.req.valid("json"), createdBy: requirePrincipal().userId };

      return c.json(await withCmsCachePurgeReport(async () => toCmsTagResponse(await createCmsTag(input))), 201);
    },
  )
  .patch(
    "/cms/tags/:tagId",
    ...adminOperation({
      operationId: "adminUpdateCmsTag",
      tags: [ADMIN_API_TAGS.cms],
      summary: "Change a CMS tag",
      description:
        "Changes the fields you send and keeps the rest. A new `slug` or `color` also goes to " +
        "every translation of the tag. A slug or a name that another tag has returns " +
        "`CONFLICT`. The cached pages that show the tag are purged. Returns the tag. Returns 404 " +
        "for an unknown tag.",
      scope: "admin:write",
      responses: {
        200: jsonResponse({ description: "The tag as saved.", schema: adminCmsTagWriteSchema }),
      },
    }),
    apiValidator("param", adminCmsTagIdParamSchema),
    apiValidator("json", adminUpdateCmsTagBodySchema),
    async (c) => {
      const input = { ...c.req.valid("json"), id: c.req.valid("param").tagId };

      return c.json(await withCmsCachePurgeReport(async () => toCmsTagResponse(await updateCmsTag(input))));
    },
  )
  .delete(
    "/cms/tags/:tagId",
    ...adminOperation({
      operationId: "adminDeleteCmsTag",
      tags: [ADMIN_API_TAGS.cms],
      summary: "Delete a CMS tag",
      description:
        "Permanently deletes a tag and removes it from every entry. When the tag is in the " +
        "default locale, all its translations go too. The cached pages that showed the tag are " +
        "purged. Returns 404 for an unknown tag.",
      scope: "admin:write",
      responses: {
        200: jsonResponse({ description: "The tag was deleted.", schema: adminCmsDeleteResultSchema }),
      },
    }),
    apiValidator("param", adminCmsTagIdParamSchema),
    async (c) => {
      const { tagId } = c.req.valid("param");

      return c.json(await withCmsCachePurgeReport(async () => {
        await deleteCmsTag(tagId);

        return { success: true as const };
      }));
    },
  );

/** Leaves out the large `content` and `fields` columns. This is a list, not a full read. */
function toCmsEntryResponse(
  entry: Pick<CmsEntry, "id" | "collection" | "slug" | "title" | "status" | "locale" | "publishedAt" | "updatedAt">
): v.InferOutput<typeof adminCmsEntrySchema> {
  return {
    id: entry.id,
    collection: entry.collection,
    slug: entry.slug,
    title: entry.title,
    status: entry.status,
    locale: entry.locale,
    publishedAt: entry.publishedAt ? entry.publishedAt.toISOString() : null,
    updatedAt: entry.updatedAt.toISOString(),
  };
}

function toCmsEntryDetailResponse(entry: CmsEntryWithTagIds): v.InferOutput<typeof adminCmsEntryDetailSchema> {
  return {
    ...toCmsEntryResponse(entry),
    content: entry.content,
    fields: entry.fields,
    seoDescription: entry.seoDescription,
    featuredImageId: entry.featuredImageId,
    tagIds: entry.tagIds,
    createdBy: entry.createdBy,
    createdAt: entry.createdAt.toISOString(),
  };
}

function toCmsMediaResponse(media: Omit<CmsMedia, "updateCounter">): v.InferOutput<typeof adminCmsMediaSchema> {
  return {
    id: media.id,
    fileName: media.fileName,
    mimeType: media.mimeType,
    sizeInBytes: media.sizeInBytes,
    bucketKey: media.bucketKey,
    url: getCmsImagePublicUrl(media.bucketKey),
    width: media.width,
    height: media.height,
    alt: media.alt,
    uploadedBy: media.uploadedBy,
    createdAt: media.createdAt.toISOString(),
    updatedAt: media.updatedAt.toISOString(),
  };
}

function toCmsTagResponse(
  tag: Pick<CmsTag, "id" | "name" | "slug" | "description" | "color" | "locale" | "createdAt" | "updatedAt">
): v.InferOutput<typeof adminCmsTagSchema> {
  return {
    id: tag.id,
    name: tag.name,
    slug: tag.slug,
    description: tag.description,
    color: tag.color,
    locale: tag.locale,
    createdAt: tag.createdAt.toISOString(),
    updatedAt: tag.updatedAt.toISOString(),
  };
}
