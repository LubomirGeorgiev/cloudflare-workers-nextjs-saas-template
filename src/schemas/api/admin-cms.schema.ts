import { collectionSchema } from "@/../cms.config";
import { DEFAULT_ADMIN_TABLE_PAGE_SIZE, MAX_ADMIN_TABLE_PAGE_SIZE } from "@/constants";
import { CMS_PURGE_STATUS } from "@/constants/cache-purge";
import { v } from "@/lib/validation";
import { integerQueryField, isoDateSchema, nullableIsoDateSchema } from "@/schemas/api/common.schema";
import { cmsEntryStatusSchema, updateCmsEntryBodySchema } from "@/schemas/cms-entry.schema";
import { updateCmsMediaSchema } from "@/schemas/cms-media.schema";
import { updateCmsTagActionSchema } from "@/schemas/cms-tag.schema";
import { idField } from "@/schemas/fields";

// Request and response shapes of the internal CMS operations. The request bodies reuse the admin
// form schemas, so the panel and the API accept the same values.

// Admin tooling is English-only, so this is plain copy, not a catalog key.
const EMPTY_PATCH_MESSAGE = "Send at least one field to change";

const pageField = integerQueryField({ min: 1, fallback: 1 });
const pageSizeField = integerQueryField({
  min: 1,
  max: MAX_ADMIN_TABLE_PAGE_SIZE,
  fallback: DEFAULT_ADMIN_TABLE_PAGE_SIZE,
});

// Validated against the deployment's configured collections, never a hard-coded list: a fork that
// renames or adds a collection gets a correct schema without touching this file.
export const adminListCmsEntriesQuerySchema = v.object({
  collection: collectionSchema,
  page: pageField,
  pageSize: pageSizeField,
});

export const adminCmsEntryIdParamSchema = v.object({
  entryId: idField("Entry ID is required"),
});

export const adminCmsMediaIdParamSchema = v.object({
  mediaId: idField("Media ID is required"),
});

export const adminCmsTagIdParamSchema = v.object({
  tagId: idField("Tag ID is required"),
});

export const adminListCmsMediaQuerySchema = v.object({
  page: pageField,
  pageSize: pageSizeField,
});

// The panel forms always send fields, so only the API refuses an empty PATCH body.
export const adminUpdateCmsEntryBodySchema = v.pipe(
  updateCmsEntryBodySchema,
  v.check(hasAnyField, EMPTY_PATCH_MESSAGE)
);

export const adminUpdateCmsMediaBodySchema = v.pipe(
  v.omit(updateCmsMediaSchema, ["mediaId"]),
  v.check(hasAnyField, EMPTY_PATCH_MESSAGE)
);

export const adminUpdateCmsTagBodySchema = v.pipe(
  v.omit(updateCmsTagActionSchema, ["id"]),
  v.check(hasAnyField, EMPTY_PATCH_MESSAGE)
);

const cmsPurgeStatusSchema = v.picklist(Object.values(CMS_PURGE_STATUS));

// The cache purge outcome of a write, the same report the admin panel shows after a save.
const adminCmsCachePurgeSchema = v.object({
  zone: cmsPurgeStatusSchema,
  workersCache: cmsPurgeStatusSchema,
});

export const adminCmsEntrySchema = v.object({
  id: v.string(),
  collection: v.string(),
  slug: v.string(),
  title: v.string(),
  status: cmsEntryStatusSchema,
  locale: v.string(),
  publishedAt: nullableIsoDateSchema,
  updatedAt: isoDateSchema,
});

export const adminCmsPublishedEntrySchema = v.object({
  ...adminCmsEntrySchema.entries,
  cachePurge: adminCmsCachePurgeSchema,
});

export const adminCmsEntryListSchema = v.object({
  entries: v.array(adminCmsEntrySchema),
  totalCount: v.number(),
  page: v.number(),
  pageSize: v.number(),
  totalPages: v.number(),
});

export const adminCmsEntryDetailSchema = v.object({
  ...adminCmsEntrySchema.entries,
  // A TipTap (ProseMirror) JSON document.
  content: v.unknown(),
  fields: v.record(v.string(), v.unknown()),
  seoDescription: v.nullable(v.string()),
  featuredImageId: v.nullable(v.string()),
  tagIds: v.array(v.string()),
  createdBy: v.string(),
  createdAt: isoDateSchema,
});

export const adminCmsEntryWriteSchema = v.object({
  ...adminCmsEntryDetailSchema.entries,
  cachePurge: adminCmsCachePurgeSchema,
});

export const adminCmsMediaSchema = v.object({
  id: v.string(),
  fileName: v.string(),
  mimeType: v.string(),
  sizeInBytes: v.number(),
  bucketKey: v.string(),
  url: v.string(),
  width: v.nullable(v.number()),
  height: v.nullable(v.number()),
  alt: v.nullable(v.string()),
  uploadedBy: v.string(),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});

export const adminCmsMediaWriteSchema = v.object({
  ...adminCmsMediaSchema.entries,
  cachePurge: adminCmsCachePurgeSchema,
});

export const adminCmsMediaListSchema = v.object({
  media: v.array(v.object({ ...adminCmsMediaSchema.entries, usageCount: v.number() })),
  totalCount: v.number(),
  page: v.number(),
  pageSize: v.number(),
  totalPages: v.number(),
});

export const adminCmsTagSchema = v.object({
  id: v.string(),
  name: v.string(),
  slug: v.string(),
  description: v.nullable(v.string()),
  color: v.nullable(v.string()),
  locale: v.string(),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});

export const adminCmsTagWriteSchema = v.object({
  ...adminCmsTagSchema.entries,
  cachePurge: adminCmsCachePurgeSchema,
});

export const adminCmsTagListSchema = v.object({
  tags: v.array(v.object({ ...adminCmsTagSchema.entries, entryCount: v.number() })),
});

export const adminCmsDeleteResultSchema = v.object({
  success: v.literal(true),
  cachePurge: adminCmsCachePurgeSchema,
});

function hasAnyField(body: Record<string, unknown>): boolean {
  return Object.values(body).some((value) => value !== undefined);
}
