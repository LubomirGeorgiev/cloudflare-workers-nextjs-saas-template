/// <reference types="@cloudflare/vitest-plugin/types" />

// The internal CMS edit operations through real requests against D1: entries, tags, and media.
// Paths come from the internal document, and the collection from the CMS config, so a fork that
// renames either keeps the coverage.

import { env } from "cloudflare:workers";
import { expect, test, vi } from "vitest";

// The CMS writes purge caches with Next helpers that need the `cacheComponents` runtime.
vi.mock("next/cache", () => ({
  cacheTag: vi.fn(),
  cacheLife: vi.fn(),
  revalidateTag: vi.fn(),
  revalidatePath: vi.fn(),
}));

import { eq, inArray } from "drizzle-orm";

import { cmsConfig, collectionSlugs } from "@/../cms.config";
import { getDB } from "@/db";
import {
  cmsEntryMediaTable,
  cmsEntryTable,
  cmsEntryTagTable,
  cmsMediaTable,
  cmsTagTable,
} from "@/db/schema";
import { DEFAULT_LOCALE, LOCALES } from "@/i18n/config";
import { v } from "@/lib/validation";
import { chunk } from "@/utils/chunk";

import { adminApiTools, pathFor, seedAdminKey, send, uid } from "./helpers/admin-api";

const db = getDB();

// A collection with no required fields, so `fields: {}` is valid. A fork without one skips the entry tests.
const COLLECTION = collectionSlugs.find((slug) => {
  const schema = (cmsConfig.collections[slug] as { fieldsSchema?: v.GenericSchema }).fieldsSchema;

  return !schema || v.safeParse(schema, {}).success;
});

const EMPTY_DOC = { type: "doc", content: [{ type: "paragraph" }] };
const TRANSLATION_LOCALE = LOCALES.find((locale) => locale !== DEFAULT_LOCALE);

interface ResponseBody {
  code?: string;
  id?: string;
  slug?: string;
  title?: string;
  status?: string;
  tagIds?: string[];
  name?: string;
  alt?: string | null;
  url?: string;
  success?: boolean;
  cachePurge?: { zone: string; workersCache: string };
  tags?: { id: string; entryCount: number }[];
  media?: { id: string; usageCount: number }[];
  totalCount?: number;
}

test("each CMS edit operation is an admin MCP tool with the matching scope", () => {
  const expected = {
    adminGetCmsEntry: "admin:read",
    adminCreateCmsEntry: "admin:write",
    adminUpdateCmsEntry: "admin:write",
    adminDeleteCmsEntry: "admin:write",
    adminListCmsMedia: "admin:read",
    adminUpdateCmsMedia: "admin:write",
    adminDeleteCmsMedia: "admin:write",
    adminListCmsTags: "admin:read",
    adminCreateCmsTag: "admin:write",
    adminUpdateCmsTag: "admin:write",
    adminDeleteCmsTag: "admin:write",
  };

  for (const [operationId, scope] of Object.entries(expected)) {
    expect(adminApiTools.find((tool) => tool.operationId === operationId)).toMatchObject({ scope });
  }
});

test("a read-only key cannot create a tag", async () => {
  const { secret } = await seedAdminKey(["admin:read"]);

  const refused = await send<ResponseBody>({
    method: "POST",
    path: pathFor({ operationId: "adminCreateCmsTag" }),
    secret,
    body: { name: uid("Tag"), slug: uid("tag").toLowerCase().replaceAll("_", "-") },
  });

  expect(refused.status).toBe(403);
});

test("a tag is created, listed, renamed, refused on a duplicate, and deleted", async () => {
  const { secret } = await seedAdminKey(["admin:read", "admin:write"]);
  const slug = uid("tag").toLowerCase().replaceAll("_", "-");
  const name = uid("Tag");

  const created = await send<ResponseBody>({ method: "POST", path: pathFor({ operationId: "adminCreateCmsTag" }), secret, body: { name, slug } });
  const tagId = created.body.id ?? "";
  expect(created.status).toBe(201);
  expect(created.body).toMatchObject({ name, slug });

  const duplicate = await send<ResponseBody>({ method: "POST", path: pathFor({ operationId: "adminCreateCmsTag" }), secret, body: { name, slug: `${slug}-2` } });
  expect(duplicate.status).toBe(409);

  const listed = await send<ResponseBody>({ method: "GET", path: pathFor({ operationId: "adminListCmsTags" }), secret });
  expect(listed.body.tags?.find((tag) => tag.id === tagId)).toMatchObject({ entryCount: 0 });

  const renamed = await send<ResponseBody>({
    method: "PATCH",
    path: pathFor({ operationId: "adminUpdateCmsTag", params: { tagId } }),
    secret,
    body: { name: `${name} renamed` },
  });
  expect(renamed.status).toBe(200);
  expect(renamed.body).toMatchObject({ name: `${name} renamed`, slug });

  const deleted = await send<ResponseBody>({ method: "DELETE", path: pathFor({ operationId: "adminDeleteCmsTag", params: { tagId } }), secret });
  const deletedAgain = await send<ResponseBody>({ method: "DELETE", path: pathFor({ operationId: "adminDeleteCmsTag", params: { tagId } }), secret });
  const unknownUpdate = await send<ResponseBody>({
    method: "PATCH",
    path: pathFor({ operationId: "adminUpdateCmsTag", params: { tagId } }),
    secret,
    body: { name: "Gone" },
  });
  expect(deleted.status).toBe(200);
  expect(deletedAgain.status).toBe(404);
  expect(unknownUpdate.status).toBe(404);
});

test.skipIf(!COLLECTION)("an entry is created, read, changed, refused on a taken slug, and deleted", async () => {
  const { secret } = await seedAdminKey(["admin:read", "admin:write"]);
  const tag = await send<ResponseBody>({
    method: "POST",
    path: pathFor({ operationId: "adminCreateCmsTag" }),
    secret,
    body: { name: uid("Tag"), slug: uid("tag").toLowerCase().replaceAll("_", "-") },
  });
  const tagId = tag.body.id ?? "";
  const slug = uid("entry").toLowerCase().replaceAll("_", "-");
  const otherSlug = `${slug}-other`;
  const entryBody = {
    collection: COLLECTION,
    title: "Admin API entry",
    content: EMPTY_DOC,
    fields: {},
    seoDescription: "An entry from the admin API test.",
  };

  const created = await send<ResponseBody>({
    method: "POST",
    path: pathFor({ operationId: "adminCreateCmsEntry" }),
    secret,
    body: { ...entryBody, slug, tagIds: [tagId] },
  });
  const entryId = created.body.id ?? "";
  expect(created.status).toBe(201);
  expect(created.body).toMatchObject({ slug, status: "draft", tagIds: [tagId] });

  await send<ResponseBody>({ method: "POST", path: pathFor({ operationId: "adminCreateCmsEntry" }), secret, body: { ...entryBody, slug: otherSlug } });
  const taken = await send<ResponseBody>({ method: "POST", path: pathFor({ operationId: "adminCreateCmsEntry" }), secret, body: { ...entryBody, slug } });
  expect(taken.status).toBe(409);

  const read = await send<ResponseBody>({ method: "GET", path: pathFor({ operationId: "adminGetCmsEntry", params: { entryId } }), secret });
  expect(read.body).toMatchObject({ id: entryId, title: "Admin API entry", tagIds: [tagId] });

  const changed = await send<ResponseBody>({
    method: "PATCH",
    path: pathFor({ operationId: "adminUpdateCmsEntry", params: { entryId } }),
    secret,
    body: { title: "Changed title", tagIds: [] },
  });
  expect(changed.status).toBe(200);
  expect(changed.body).toMatchObject({ title: "Changed title", slug, tagIds: [] });

  const slugTaken = await send<ResponseBody>({
    method: "PATCH",
    path: pathFor({ operationId: "adminUpdateCmsEntry", params: { entryId } }),
    secret,
    body: { slug: otherSlug },
  });
  expect(slugTaken.status).toBe(409);

  const deleted = await send<ResponseBody>({ method: "DELETE", path: pathFor({ operationId: "adminDeleteCmsEntry", params: { entryId } }), secret });
  const missing = await send<ResponseBody>({ method: "GET", path: pathFor({ operationId: "adminGetCmsEntry", params: { entryId } }), secret });
  const missingUpdate = await send<ResponseBody>({
    method: "PATCH",
    path: pathFor({ operationId: "adminUpdateCmsEntry", params: { entryId } }),
    secret,
    body: { title: "Gone" },
  });
  const missingDelete = await send<ResponseBody>({ method: "DELETE", path: pathFor({ operationId: "adminDeleteCmsEntry", params: { entryId } }), secret });
  expect(deleted.status).toBe(200);
  expect(missing.status).toBe(404);
  expect(missingUpdate.status).toBe(404);
  expect(missingDelete.status).toBe(404);
});

async function seedMedia(userId: string) {
  const [media] = await db.insert(cmsMediaTable).values({
    fileName: "image.png",
    mimeType: "image/png",
    sizeInBytes: 4,
    bucketKey: `cms-images/test/${uid("image")}.png`,
    uploadedBy: userId,
  }).returning();

  return media;
}

test.skipIf(!COLLECTION)("media is listed with its use, changed, and kept while an entry uses it", async () => {
  const { secret, userId } = await seedAdminKey(["admin:read", "admin:write"]);
  const media = await seedMedia(userId);
  const [entry] = await db.insert(cmsEntryTable).values({
    collection: COLLECTION ?? collectionSlugs[0],
    title: "Uses the image",
    slug: uid("uses-image").toLowerCase().replaceAll("_", "-"),
    content: EMPTY_DOC,
    fields: {},
    status: "draft",
    createdBy: userId,
  }).returning();
  await db.insert(cmsEntryMediaTable).values({ entryId: entry.id, mediaId: media.id, position: -1 });

  const listed = await send<ResponseBody>({ method: "GET", path: `${pathFor({ operationId: "adminListCmsMedia" })}?pageSize=500`, secret });
  expect(listed.status).toBe(200);
  expect(listed.body.media?.find((item) => item.id === media.id)).toMatchObject({ usageCount: 1 });

  const changed = await send<ResponseBody>({
    method: "PATCH",
    path: pathFor({ operationId: "adminUpdateCmsMedia", params: { mediaId: media.id } }),
    secret,
    body: { alt: "A test image" },
  });
  expect(changed.status).toBe(200);
  expect(changed.body).toMatchObject({ alt: "A test image" });
  expect(changed.body.url).toContain(media.bucketKey);

  const inUse = await send<ResponseBody>({ method: "DELETE", path: pathFor({ operationId: "adminDeleteCmsMedia", params: { mediaId: media.id } }), secret });
  const unknown = await send<ResponseBody>({ method: "DELETE", path: pathFor({ operationId: "adminDeleteCmsMedia", params: { mediaId: uid("cms_mda") } }), secret });
  expect(inUse.status).toBe(409);
  expect(unknown.status).toBe(404);
});

// The integration pool has no R2 binding; a fork that adds one gets this coverage.
test.skipIf(!(env as { R2_BUCKET?: R2Bucket }).R2_BUCKET)("free media is deleted from D1 and R2", async () => {
  const { secret, userId } = await seedAdminKey(["admin:read", "admin:write"]);
  const media = await seedMedia(userId);
  await env.R2_BUCKET.put(media.bucketKey, new Uint8Array([1, 2, 3, 4]));

  const deleted = await send<ResponseBody>({ method: "DELETE", path: pathFor({ operationId: "adminDeleteCmsMedia", params: { mediaId: media.id } }), secret });

  expect(deleted.status).toBe(200);
  expect(await env.R2_BUCKET.get(media.bucketKey)).toBeNull();
});

function slugFor(prefix: string): string {
  return uid(prefix).toLowerCase().replaceAll("_", "-");
}

async function createTag(secret: string): Promise<string> {
  const tag = await send<ResponseBody>({
    method: "POST",
    path: pathFor({ operationId: "adminCreateCmsTag" }),
    secret,
    body: { name: uid("Tag"), slug: slugFor("tag") },
  });

  return tag.body.id ?? "";
}

function entryBodyFor(slug: string) {
  return {
    collection: COLLECTION,
    slug,
    title: "Admin API entry",
    content: EMPTY_DOC,
    fields: {},
    seoDescription: "An entry from the admin API test.",
  };
}

test.skipIf(!COLLECTION)("an unknown tag id writes nothing on create and on update", async () => {
  const { secret } = await seedAdminKey(["admin:read", "admin:write"]);
  const keptTagId = await createTag(secret);
  const deletedTagId = await createTag(secret);
  await send<ResponseBody>({ method: "DELETE", path: pathFor({ operationId: "adminDeleteCmsTag", params: { tagId: deletedTagId } }), secret });
  const refusedSlug = slugFor("refused");

  const refusedCreate = await send<ResponseBody>({
    method: "POST",
    path: pathFor({ operationId: "adminCreateCmsEntry" }),
    secret,
    body: { ...entryBodyFor(refusedSlug), tagIds: [keptTagId, deletedTagId] },
  });
  expect(refusedCreate.status).toBe(400);
  expect(await db.select().from(cmsEntryTable).where(eq(cmsEntryTable.slug, refusedSlug))).toEqual([]);

  const created = await send<ResponseBody>({
    method: "POST",
    path: pathFor({ operationId: "adminCreateCmsEntry" }),
    secret,
    body: { ...entryBodyFor(slugFor("entry")), tagIds: [keptTagId] },
  });
  const entryId = created.body.id ?? "";

  const refusedUpdate = await send<ResponseBody>({
    method: "PATCH",
    path: pathFor({ operationId: "adminUpdateCmsEntry", params: { entryId } }),
    secret,
    body: { title: "Must not save", tagIds: [deletedTagId] },
  });
  const read = await send<ResponseBody>({ method: "GET", path: pathFor({ operationId: "adminGetCmsEntry", params: { entryId } }), secret });
  expect(refusedUpdate.status).toBe(400);
  expect(read.body).toMatchObject({ title: "Admin API entry", tagIds: [keptTagId] });
});

test.skipIf(!COLLECTION)("content that is not a TipTap doc is refused", async () => {
  const { secret } = await seedAdminKey(["admin:read", "admin:write"]);

  for (const content of ["plain text", { type: "paragraph" }, { type: "doc", content: [{ text: "no type" }] }]) {
    const refused = await send<ResponseBody>({
      method: "POST",
      path: pathFor({ operationId: "adminCreateCmsEntry" }),
      secret,
      body: { ...entryBodyFor(slugFor("bad-content")), content },
    });

    expect(refused.status).toBe(400);
  }
});

test.skipIf(!COLLECTION)("a tags-only PATCH saves, and an empty PATCH is refused", async () => {
  const { secret, userId } = await seedAdminKey(["admin:read", "admin:write"]);
  const tagId = await createTag(secret);
  const created = await send<ResponseBody>({
    method: "POST",
    path: pathFor({ operationId: "adminCreateCmsEntry" }),
    secret,
    body: entryBodyFor(slugFor("entry")),
  });
  const entryId = created.body.id ?? "";
  const media = await seedMedia(userId);

  const tagged = await send<ResponseBody>({
    method: "PATCH",
    path: pathFor({ operationId: "adminUpdateCmsEntry", params: { entryId } }),
    secret,
    body: { tagIds: [tagId, tagId] },
  });
  expect(tagged.status).toBe(200);
  expect(tagged.body).toMatchObject({ title: "Admin API entry", tagIds: [tagId] });
  expect(await db.select().from(cmsEntryTagTable).where(eq(cmsEntryTagTable.entryId, entryId))).toHaveLength(1);

  const emptyPatches = await Promise.all([
    send<ResponseBody>({ method: "PATCH", path: pathFor({ operationId: "adminUpdateCmsEntry", params: { entryId } }), secret, body: {} }),
    send<ResponseBody>({ method: "PATCH", path: pathFor({ operationId: "adminUpdateCmsMedia", params: { mediaId: media.id } }), secret, body: {} }),
    send<ResponseBody>({ method: "PATCH", path: pathFor({ operationId: "adminUpdateCmsTag", params: { tagId } }), secret, body: {} }),
  ]);
  expect(emptyPatches.map((response) => response.status)).toEqual([400, 400, 400]);
});

test.skipIf(!COLLECTION)("each CMS write reports its cache purge", async () => {
  const { secret, userId } = await seedAdminKey(["admin:read", "admin:write"]);
  const media = await seedMedia(userId);
  const tag = await send<ResponseBody>({
    method: "POST",
    path: pathFor({ operationId: "adminCreateCmsTag" }),
    secret,
    body: { name: uid("Tag"), slug: slugFor("tag") },
  });
  const tagId = tag.body.id ?? "";
  const entry = await send<ResponseBody>({
    method: "POST",
    path: pathFor({ operationId: "adminCreateCmsEntry" }),
    secret,
    body: entryBodyFor(slugFor("entry")),
  });
  const entryId = entry.body.id ?? "";

  const writes = [
    tag,
    entry,
    await send<ResponseBody>({ method: "PATCH", path: pathFor({ operationId: "adminUpdateCmsTag", params: { tagId } }), secret, body: { name: uid("Tag") } }),
    await send<ResponseBody>({ method: "PATCH", path: pathFor({ operationId: "adminUpdateCmsEntry", params: { entryId } }), secret, body: { title: "New" } }),
    await send<ResponseBody>({ method: "POST", path: pathFor({ operationId: "adminPublishCmsEntry", params: { entryId } }), secret }),
    await send<ResponseBody>({ method: "PATCH", path: pathFor({ operationId: "adminUpdateCmsMedia", params: { mediaId: media.id } }), secret, body: { alt: "Alt" } }),
    await send<ResponseBody>({ method: "DELETE", path: pathFor({ operationId: "adminDeleteCmsEntry", params: { entryId } }), secret }),
    await send<ResponseBody>({ method: "DELETE", path: pathFor({ operationId: "adminDeleteCmsTag", params: { tagId } }), secret }),
  ];

  for (const write of writes) {
    expect(write.status).toBeLessThan(300);
    expect(write.body.cachePurge).toEqual({ zone: expect.any(String), workersCache: expect.any(String) });
  }
});

test("the media list counts use on a page of more than 100 files", async () => {
  const { secret, userId } = await seedAdminKey(["admin:read", "admin:write"]);
  const rows = Array.from({ length: 120 }, () => ({
    fileName: "image.png",
    mimeType: "image/png",
    sizeInBytes: 4,
    bucketKey: `cms-images/test/${uid("bulk")}.png`,
    uploadedBy: userId,
  }));
  const [firstInsert, ...otherInserts] = chunk({ items: rows, size: 5 }).map((rowChunk) =>
    db.insert(cmsMediaTable).values(rowChunk)
  );
  await db.batch([firstInsert, ...otherInserts]);

  const listed = await send<ResponseBody>({ method: "GET", path: `${pathFor({ operationId: "adminListCmsMedia" })}?pageSize=500`, secret });

  expect(listed.status).toBe(200);
  expect(listed.body.media?.length).toBeGreaterThan(100);
  expect(listed.body.media?.every((item) => Number.isInteger(item.usageCount))).toBe(true);
});

test.skipIf(!COLLECTION)("a media change rewrites only the entries whose image node changes", async () => {
  const { secret, userId } = await seedAdminKey(["admin:read", "admin:write"]);
  const media = await seedMedia(userId);
  const imageDoc = (alt: string) => ({
    type: "doc",
    content: [{ type: "image", attrs: { src: `/cms-images/${media.bucketKey}`, alt, title: alt } }],
  });
  const [staleEntry, currentEntry] = await db.insert(cmsEntryTable).values([
    { alt: "Old alt", slug: slugFor("stale") },
    { alt: "New alt", slug: slugFor("current") },
  ].map(({ alt, slug }) => ({
    collection: COLLECTION ?? collectionSlugs[0],
    title: "Shows the image",
    slug,
    content: imageDoc(alt),
    fields: {},
    status: "draft" as const,
    createdBy: userId,
  }))).returning();
  await db.insert(cmsEntryMediaTable).values([
    { entryId: staleEntry.id, mediaId: media.id, position: 0 },
    { entryId: currentEntry.id, mediaId: media.id, position: 0 },
  ]);

  const changed = await send<ResponseBody>({
    method: "PATCH",
    path: pathFor({ operationId: "adminUpdateCmsMedia", params: { mediaId: media.id } }),
    secret,
    body: { alt: "New alt" },
  });
  const entries = await db
    .select()
    .from(cmsEntryTable)
    .where(inArray(cmsEntryTable.id, [staleEntry.id, currentEntry.id]));
  const byId = new Map(entries.map((entry) => [entry.id, entry]));

  expect(changed.status).toBe(200);
  expect(byId.get(staleEntry.id)?.content).toEqual(imageDoc("New alt"));
  expect(byId.get(staleEntry.id)?.updateCounter).toBe((staleEntry.updateCounter ?? 0) + 1);
  expect(byId.get(currentEntry.id)?.updateCounter).toBe(currentEntry.updateCounter);
});

test.skipIf(!TRANSLATION_LOCALE)("a tag slug and color change moves the whole translation group", async () => {
  const { secret, userId } = await seedAdminKey(["admin:read", "admin:write"]);
  const slug = slugFor("group");
  const tagId = await createTag(secret);
  await db.update(cmsTagTable).set({ slug }).where(eq(cmsTagTable.id, tagId));
  const [translation] = await db.insert(cmsTagTable).values({
    name: uid("Translated"),
    slug,
    locale: TRANSLATION_LOCALE ?? DEFAULT_LOCALE,
    createdBy: userId,
  }).returning();
  const newSlug = `${slug}-moved`;

  const changed = await send<ResponseBody>({
    method: "PATCH",
    path: pathFor({ operationId: "adminUpdateCmsTag", params: { tagId } }),
    secret,
    body: { slug: newSlug, color: "#123456" },
  });
  const group = await db.select().from(cmsTagTable).where(inArray(cmsTagTable.id, [tagId, translation.id]));

  expect(changed.status).toBe(200);
  expect(group.map(({ slug: groupSlug, color }) => ({ slug: groupSlug, color }))).toEqual([
    { slug: newSlug, color: "#123456" },
    { slug: newSlug, color: "#123456" },
  ]);
});
