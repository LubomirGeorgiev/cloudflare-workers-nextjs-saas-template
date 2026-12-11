import "server-only";

import { eq, inArray } from "drizzle-orm";

import { cmsConfig, type CollectionsUnion } from "@/../cms.config";
import { CMS_ENTRY_STATUS } from "@/app/enums";
import { getDB } from "@/db";
import {
  cmsEntryMediaTable,
  cmsEntryTable,
  cmsEntryTagTable,
  cmsTagTable,
  createCmsEntryId,
  type CmsEntry,
} from "@/db/schema";
import { ActionError } from "@/lib/action-error";
import {
  invalidateDeletedCmsEntry,
  invalidateEntryAndCollection,
} from "@/lib/cms/cms-cache-invalidation";
import { getPublishStateChange } from "@/lib/cms/cms-invalidation-scopes";
import { getCmsNavigationEntryPaths } from "@/lib/cms/cms-navigation-entry-paths";
import {
  removeCmsEntrySearch,
  syncCmsEntrySearch,
} from "@/lib/cms/cms-search";
import {
  handlePublishedAt,
  validateEntryFields,
  validateSeoDescription,
} from "@/lib/cms/entry/helpers";
import {
  deleteCmsPublishSchedule,
  syncCmsPublishSchedule,
} from "@/lib/cms/entry/publishing";
import {
  assertCmsSlugAvailable,
  cmsGroupSlugRenameQuery,
  syncCmsGroupSearch,
} from "@/lib/cms/entry/slug-group";
import {
  createCmsEntryParamsSchema,
  createCmsEntryTranslationParamsSchema,
  deleteCmsEntryParamsSchema,
  updateCmsEntryParamsSchema,
} from "@/lib/cms/entry/schemas";
import type {
  CreateCmsEntryParams,
  CreateCmsEntryTranslationParams,
  DeleteCmsEntryParams,
  UpdateCmsEntryParams,
} from "@/lib/cms/entry/types";
import { recordCmsEntryVersion } from "@/lib/cms/entry/version-history";
import { generateSeoDescription } from "@/lib/cms/generate-seo-description";
import { syncEntryMediaRelationships } from "@/lib/cms/media-tracking";
import { translateEntryFields } from "@/lib/cms/translate-entry";
import {
  computeEntryTranslatableHashes,
  computeStaleFields,
} from "@/lib/cms/translation-staleness";
import { DEFAULT_LOCALE, isKnownLocale } from "@/i18n/config";
import type { SourceContentHashes } from "@/types/cms";
import { v } from "@/lib/validation";
import { idField } from "@/schemas/fields";
import { chunk } from "@/utils/chunk";

// A tag link row binds about six parameters, so ten rows stay under D1's 100 per statement.
const TAG_LINK_INSERT_CHUNK_SIZE = 10;

// Admin tooling is English-only, so this is plain copy, not a catalog key.
const RETRANSLATE_UNAVAILABLE_MESSAGE =
  "AI translation was unavailable, so the translation was not changed. Try again later, or " +
  "edit it by hand.";

export async function createCmsEntry<T extends CollectionsUnion>(
  params: CreateCmsEntryParams<T>
): Promise<CmsEntryWithTagIds> {
  const validated = v.parse(createCmsEntryParamsSchema, params);
  const { collectionSlug, slug, title, content, fields, seoDescription, status, publishedAt, createdBy, tagIds, featuredImageId } = validated;

  const db = getDB();

  const collection = cmsConfig.collections[collectionSlug as T];
  if (!collection) {
    throw new Error(`Collection "${String(collectionSlug)}" not found in CMS config`);
  }

  const validatedFields = validateEntryFields(fields, collection);

  let finalSeoDescription = seoDescription;
  if (!finalSeoDescription || finalSeoDescription.trim() === "") {
    const generatedDescription = await generateSeoDescription({
      title,
      content,
      collectionSlug: collection.slug as CollectionsUnion,
    });
    if (generatedDescription) {
      finalSeoDescription = generatedDescription;
    }
  }

  validateSeoDescription(finalSeoDescription);

  const existingEntry = await db.query.cmsEntryTable.findFirst({
    where: {
      collection: collection.slug as CollectionsUnion,
      slug,
      locale: DEFAULT_LOCALE,
    },
  });

  if (existingEntry) {
    throw new ActionError("CONFLICT", `Entry with slug "${slug}" already exists in collection "${collection.slug}" for locale "${DEFAULT_LOCALE}"`);
  }

  const finalPublishedAt = handlePublishedAt(status, publishedAt);
  const uniqueTagIds = await assertCmsTagsExist(tagIds);
  // The id is made here so the entry row and its tag links insert in one atomic batch.
  const entryId = createCmsEntryId();

  const entryInsert = db.insert(cmsEntryTable).values({
    id: entryId,
    collection: collection.slug as CollectionsUnion,
    slug,
    locale: DEFAULT_LOCALE,
    title,
    content,
    fields: validatedFields,
    seoDescription: finalSeoDescription,
    status,
    publishedAt: finalPublishedAt,
    createdBy,
    featuredImageId,
  }).returning();

  const [[newEntry]] = uniqueTagIds.length > 0
    ? await db.batch([entryInsert, ...insertEntryTagLinks({ entryId, tagIds: uniqueTagIds })])
    : [await entryInsert];

  await syncCreatedEntrySideEffects({ entry: newEntry });

  await syncCmsPublishSchedule(newEntry);

  return { ...newEntry, tagIds: uniqueTagIds };
}

async function syncCreatedEntrySideEffects({
  entry,
}: {
  entry: CmsEntry;
}): Promise<void> {
  const collectionSlug = entry.collection;

  await syncEntryMediaRelationships({
    entryId: entry.id,
    content: entry.content,
    featuredImageId: entry.featuredImageId,
  });

  await syncCmsEntrySearch({
    entryId: entry.id,
    collection: collectionSlug,
    slug: entry.slug,
    title: entry.title,
    seoDescription: entry.seoDescription,
    content: entry.content,
  });

  // Only a published row is warmed back: a draft would fetch a 404 and store nothing.
  await invalidateEntryAndCollection({
    collectionSlug,
    slug: entry.slug,
    warm: entry.status === CMS_ENTRY_STATUS.PUBLISHED,
    publishStateChange: getPublishStateChange({ statusBefore: null, statusAfter: entry.status }),
  });
}

async function resolveUpdatedSeoDescription({
  content,
  existingEntry,
  seoDescription,
  title,
}: {
  content: UpdateCmsEntryParams["content"];
  existingEntry: CmsEntry;
  seoDescription: UpdateCmsEntryParams["seoDescription"];
  title: UpdateCmsEntryParams["title"];
}): Promise<string | null | undefined> {
  const contentOrTitleChanged = content !== undefined || title !== undefined;
  const shouldGenerateSeo =
    seoDescription === undefined &&
    contentOrTitleChanged &&
    (!existingEntry.seoDescription || existingEntry.seoDescription.trim() === "");

  if (!shouldGenerateSeo) {
    return seoDescription;
  }

  const generatedDescription = await generateSeoDescription({
    title: title ?? existingEntry.title,
    content: content ?? existingEntry.content,
    collectionSlug: existingEntry.collection,
    // `locale` is a raw text column; fall back to the default if it left the catalog.
    locale: isKnownLocale(existingEntry.locale) ? existingEntry.locale : DEFAULT_LOCALE,
  });

  return generatedDescription || seoDescription;
}

export async function updateCmsEntry(params: UpdateCmsEntryParams): Promise<CmsEntryWithTagIds | null> {
  const validated = v.parse(updateCmsEntryParamsSchema, params);
  const { id, slug, title, content, fields, seoDescription, status, publishedAt, tagIds, featuredImageId, sourceContentHashes } = validated;

  const db = getDB();

  const existingEntry = await db.query.cmsEntryTable.findFirst({
    where: { id: id },
  });

  if (!existingEntry) {
    throw new ActionError("NOT_FOUND", `Entry with id "${id}" not found`);
  }

  const collection = cmsConfig.collections[existingEntry.collection];
  if (!collection) {
    throw new Error(`Collection "${existingEntry.collection}" not found in CMS config`);
  }

  let validatedFields: Record<string, unknown> | undefined = undefined;
  if (fields !== undefined) {
    validatedFields = validateEntryFields(fields, collection);
  }

  const finalSeoDescription = await resolveUpdatedSeoDescription({
    content,
    existingEntry,
    seoDescription,
    title,
  });

  validateSeoDescription(finalSeoDescription);

  const isSlugChanging = slug !== undefined && slug !== existingEntry.slug;

  if (isSlugChanging) {
    await assertCmsSlugAvailable({ collection: existingEntry.collection, slug });
  }

  const uniqueTagIds = tagIds === undefined ? undefined : await assertCmsTagsExist(tagIds);

  const finalStatus = status ?? existingEntry.status;
  const finalPublishedAt = publishedAt !== undefined
    ? handlePublishedAt(finalStatus, publishedAt, existingEntry.publishedAt)
    : undefined;

  const updateData = {
    slug,
    title,
    content,
    fields: validatedFields,
    seoDescription: finalSeoDescription,
    status,
    publishedAt: finalPublishedAt,
    featuredImageId,
    sourceContentHashes,
  };

  const filteredUpdateData = Object.fromEntries(
    Object.entries(updateData).filter(([__, value]) => value !== undefined)
  );

  // A tags-only change still bumps updatedAt, because the tags are part of the entry.
  const entryUpdate = db
    .update(cmsEntryTable)
    .set(Object.keys(filteredUpdateData).length > 0 ? filteredUpdateData : { updatedAt: new Date() })
    .where(eq(cmsEntryTable.id, id))
    .returning();

  const groupSlugRename = isSlugChanging
    ? [cmsGroupSlugRenameQuery({
      collection: existingEntry.collection,
      fromSlug: existingEntry.slug,
      toSlug: slug,
    })]
    : [];
  const tagLinkWrites = uniqueTagIds === undefined
    ? []
    : [
      db.delete(cmsEntryTagTable).where(eq(cmsEntryTagTable.entryId, id)),
      ...insertEntryTagLinks({ entryId: id, tagIds: uniqueTagIds }),
    ];

  // D1 has no transactions: one batch, so the row, its locale siblings, and its tag links move together.
  // Only the edited row gets a version snapshot; the siblings are not re-versioned.
  const [[updatedEntry]] = await db.batch([entryUpdate, ...groupSlugRename, ...tagLinkWrites]);

  if (content !== undefined || featuredImageId !== undefined) {
    await syncEntryMediaRelationships({
      entryId: id,
      content: content ?? existingEntry.content,
      featuredImageId: featuredImageId !== undefined ? featuredImageId : existingEntry.featuredImageId,
    });
  }

  // A slug change moved every locale row, and the index stores the slug, so all rows re-index.
  if (isSlugChanging) {
    await syncCmsGroupSearch({ collection: updatedEntry.collection, slug: updatedEntry.slug });
  } else {
    await syncCmsEntrySearch({
      entryId: updatedEntry.id,
      collection: updatedEntry.collection,
      slug: updatedEntry.slug,
      title: updatedEntry.title,
      seoDescription: updatedEntry.seoDescription,
      content: updatedEntry.content,
    });
  }

  await recordCmsEntryVersion({
    existingEntry,
    snapshot: {
      title: title ?? existingEntry.title,
      content: content ?? existingEntry.content,
      fields: validatedFields ?? existingEntry.fields,
      slug: slug ?? existingEntry.slug,
      seoDescription: finalSeoDescription ?? existingEntry.seoDescription,
      status: status ?? existingEntry.status,
      publishedAt: updatedEntry.publishedAt,
      featuredImageId: featuredImageId !== undefined ? featuredImageId : existingEntry.featuredImageId,
    },
  });

  const oldSlug = existingEntry.slug;
  const newSlug = slug ?? oldSlug;
  const collectionSlug = existingEntry.collection;

  // A rename leaves the old slug's page stored and its tag live, so both slugs go; only the new one
  // is warmed back, and only when the row is published.
  await invalidateEntryAndCollection({
    collectionSlug,
    slug: newSlug,
    alsoPurgeSlugs: [oldSlug],
    warm: updatedEntry?.status === CMS_ENTRY_STATUS.PUBLISHED,
    publishStateChange: getPublishStateChange({
      statusBefore: existingEntry.status,
      statusAfter: updatedEntry.status,
    }),
  });

  await syncCmsPublishSchedule(updatedEntry);

  return updatedEntry
    ? { ...updatedEntry, tagIds: uniqueTagIds ?? await getCmsEntryTagIds(id) }
    : null;
}

// Checked before the first write, so an unknown tag id cannot leave a half-saved entry.
async function assertCmsTagsExist(tagIds: string[] | undefined): Promise<string[]> {
  const uniqueTagIds = [...new Set(tagIds ?? [])];

  if (uniqueTagIds.length === 0) {
    return uniqueTagIds;
  }

  const foundTags = await getDB()
    .select({ id: cmsTagTable.id })
    .from(cmsTagTable)
    .where(inArray(cmsTagTable.id, uniqueTagIds));
  const foundIds = new Set(foundTags.map((tag) => tag.id));
  const unknownIds = uniqueTagIds.filter((tagId) => !foundIds.has(tagId));

  if (unknownIds.length > 0) {
    throw new ActionError("BAD_REQUEST", `Unknown tag ids: ${unknownIds.join(", ")}`);
  }

  return uniqueTagIds;
}

async function getCmsEntryTagIds(entryId: string): Promise<string[]> {
  const links = await getDB()
    .select({ tagId: cmsEntryTagTable.tagId })
    .from(cmsEntryTagTable)
    .where(eq(cmsEntryTagTable.entryId, entryId));

  return links.map((link) => link.tagId);
}

function insertEntryTagLinks({ entryId, tagIds }: { entryId: string; tagIds: string[] }) {
  const db = getDB();

  return chunk({ items: tagIds, size: TAG_LINK_INSERT_CHUNK_SIZE }).map((tagIdChunk) =>
    db.insert(cmsEntryTagTable).values(tagIdChunk.map((tagId) => ({ entryId, tagId })))
  );
}

export async function deleteCmsEntry(params: DeleteCmsEntryParams): Promise<CmsEntry> {
  const validated = v.parse(deleteCmsEntryParamsSchema, params);
  const { id } = validated;

  const db = getDB();

  const existingEntry = await db.query.cmsEntryTable.findFirst({
    where: { id: id },
  });

  if (!existingEntry) {
    throw new ActionError("NOT_FOUND", `Entry with id "${id}" not found`);
  }

  const collectionSlug = existingEntry.collection;
  const slug = existingEntry.slug;

  // Navigation anchors on the default-locale row (its `entryId` FK) and that same row is the i18n fallback
  // base, so deleting it must take the whole translation group: a surviving translation sibling would be
  // orphaned (no fallback) and its nav item cascades away regardless. Deleting a translation drops just that locale row. Mirrors deleteCmsTag's canonical-vs-translation policy.
  const entriesToDelete = existingEntry.locale === DEFAULT_LOCALE
    ? await db.query.cmsEntryTable.findMany({
        where: { collection: collectionSlug, slug },
      })
    : [existingEntry];

  // The navigation item cascades away with the anchor row, so its page path is read first.
  const pagePathnames = await getCmsNavigationEntryPaths({ entries: [{ collection: collectionSlug, slug }] });

  for (const entry of entriesToDelete) {
    await db.delete(cmsEntryMediaTable).where(eq(cmsEntryMediaTable.entryId, entry.id));
    await db.delete(cmsEntryTable).where(eq(cmsEntryTable.id, entry.id));

    await removeCmsEntrySearch({ entryId: entry.id });
    await deleteCmsPublishSchedule(entry.id);
  }

  // Every sibling shares (collection, slug), so one invalidation covers the group.
  await invalidateDeletedCmsEntry({
    collectionSlug,
    slug,
    pagePathnames,
    publishStateChange: entriesToDelete
      .map((entry) => getPublishStateChange({ statusBefore: entry.status, statusAfter: null }))
      .find((change) => change !== null) ?? null,
  });

  return existingEntry;
}

// Creates a new translation: a sibling row sharing (collection, slug) with a
// different locale, seeded as a DRAFT copy of the source content for a translator
// to edit in place. Does not touch the source row.
export async function createCmsEntryTranslation<T extends CollectionsUnion>(
  params: CreateCmsEntryTranslationParams
): Promise<CmsEntry & { aiTranslated: boolean }> {
  const validated = v.parse(createCmsEntryTranslationParamsSchema, params);
  const { collectionSlug, slug, sourceLocale, targetLocale, createdBy, autoTranslate } = validated;

  const db = getDB();

  const collection = cmsConfig.collections[collectionSlug as T];
  if (!collection) {
    throw new Error(`Collection "${String(collectionSlug)}" not found in CMS config`);
  }

  const sourceEntry = await db.query.cmsEntryTable.findFirst({
    where: {
      collection: collection.slug as CollectionsUnion,
      slug,
      locale: sourceLocale,
    },
  });

  if (!sourceEntry) {
    throw new Error(
      `Entry with slug "${slug}" and locale "${sourceLocale}" not found in collection "${collection.slug}"`
    );
  }

  const existingTranslation = await db.query.cmsEntryTable.findFirst({
    where: {
      collection: collection.slug as CollectionsUnion,
      slug,
      locale: targetLocale,
    },
  });

  if (existingTranslation) {
    throw new Error(
      `Entry with slug "${slug}" already has a "${targetLocale}" translation in collection "${collection.slug}"`
    );
  }

  // AI-translate the seeded copy from the source locale. The model never sees the
  // ProseMirror structure — only leaf strings are translated and written back —
  // and any failure falls back to a verbatim copy (see translateEntryFields).
  const translated = autoTranslate
    ? await translateEntryFields({
        title: sourceEntry.title,
        seoDescription: sourceEntry.seoDescription,
        content: sourceEntry.content,
        sourceLocale,
        targetLocale,
      })
    : {
        title: sourceEntry.title,
        seoDescription: sourceEntry.seoDescription,
        content: sourceEntry.content,
        translated: false,
      };

  // Snapshot the canonical (default-locale) source's content hashes so the editor can later detect when that
  // source drifts. Translating straight from the default locale means we already hold it; otherwise fetch it.
  // No default row, or the target IS the default locale → null (nothing canonical to be stale against).
  const defaultSourceEntry =
    sourceLocale === DEFAULT_LOCALE
      ? sourceEntry
      : await db.query.cmsEntryTable.findFirst({
          where: {
            collection: collection.slug as CollectionsUnion,
            slug,
            locale: DEFAULT_LOCALE,
          },
        });

  const sourceContentHashes: SourceContentHashes | null =
    targetLocale !== DEFAULT_LOCALE && defaultSourceEntry
      ? computeEntryTranslatableHashes({
          title: defaultSourceEntry.title,
          seoDescription: defaultSourceEntry.seoDescription,
          content: defaultSourceEntry.content,
        })
      : null;

  const [newEntry] = await db.insert(cmsEntryTable).values({
    collection: collection.slug as CollectionsUnion,
    slug,
    locale: targetLocale,
    title: translated.title,
    content: translated.content,
    fields: sourceEntry.fields,
    seoDescription: translated.seoDescription,
    featuredImageId: sourceEntry.featuredImageId,
    status: CMS_ENTRY_STATUS.DRAFT,
    createdBy,
    sourceContentHashes,
  }).returning();

  const sourceTags = await db.query.cmsEntryTagTable.findMany({
    where: { entryId: sourceEntry.id },
  });

  if (sourceTags.length > 0) {
    await db.insert(cmsEntryTagTable).values(
      sourceTags.map((sourceTag) => ({
        entryId: newEntry.id,
        tagId: sourceTag.tagId,
      }))
    );
  }

  await syncCreatedEntrySideEffects({ entry: newEntry });

  return { ...newEntry, aiTranslated: translated.translated };
}

// Loads a non-default translation row together with its canonical (default-locale)
// source and the source's current hashes. Throws if either row is missing or if `id` is the source.
async function loadTranslationWithSource(id: string): Promise<{
  translationEntry: CmsEntry;
  sourceEntry: CmsEntry;
  currentHashes: SourceContentHashes;
}> {
  const db = getDB();

  const translationEntry = await db.query.cmsEntryTable.findFirst({ where: { id } });
  if (!translationEntry) {
    throw new ActionError("NOT_FOUND", `Entry with id "${id}" not found`);
  }
  if (translationEntry.locale === DEFAULT_LOCALE) {
    throw new Error("The default-locale entry is the source and is never out of date");
  }

  const sourceEntry = await db.query.cmsEntryTable.findFirst({
    where: {
      collection: translationEntry.collection,
      slug: translationEntry.slug,
      locale: DEFAULT_LOCALE,
    },
  });
  if (!sourceEntry) {
    throw new Error(`No default-locale source found for "${translationEntry.slug}"`);
  }

  const currentHashes = computeEntryTranslatableHashes({
    title: sourceEntry.title,
    seoDescription: sourceEntry.seoDescription,
    content: sourceEntry.content,
  });

  return { translationEntry, sourceEntry, currentHashes };
}

// Moves only the source-hash snapshot on a translation row — no content change, so
// (unlike updateCmsEntry) it creates no version-history row and needs no search/media
// re-sync. The editor's sibling read is uncached, so a refresh clears the stale flag.
async function snapshotSourceContentHashes(
  id: string,
  sourceContentHashes: SourceContentHashes
): Promise<CmsEntry | null> {
  const db = getDB();
  const [updated] = await db
    .update(cmsEntryTable)
    .set({ sourceContentHashes })
    .where(eq(cmsEntryTable.id, id))
    .returning();
  return updated ?? null;
}

// Re-translates a stale translation from the canonical source, overwriting only the fields that drifted,
// then re-snapshots the source hashes so the row reads as up to date. Translations are treated as
// disposable AI output (not hand-tuned), so overwriting is safe; translating only the changed fields avoids re-processing an unchanged body on a title-only edit.
export async function retranslateCmsEntry(params: { id: string }): Promise<CmsEntry | null> {
  const { id } = v.parse(v.object({ id: idField() }), params);

  const { translationEntry, sourceEntry, currentHashes } = await loadTranslationWithSource(id);

  const staleFields = computeStaleFields({
    snapshot: translationEntry.sourceContentHashes,
    current: currentHashes,
  });

  // Nothing drifted (or no baseline) — just re-anchor the snapshot so any badge clears.
  if (staleFields.length === 0) {
    return snapshotSourceContentHashes(id, currentHashes);
  }

  // `locale` is a raw text column, so narrow it at runtime rather than trusting an
  // `as` cast: a row whose locale left the catalog (removed from LOCALES, or hand-inserted)
  // must fail loudly instead of firing a mis-targeted translation request.
  const targetLocale = translationEntry.locale;
  if (!isKnownLocale(targetLocale)) {
    throw new Error(`Translation entry "${id}" has an unsupported locale: "${targetLocale}"`);
  }

  const translated = await translateEntryFields({
    title: sourceEntry.title,
    seoDescription: sourceEntry.seoDescription,
    content: sourceEntry.content,
    sourceLocale: DEFAULT_LOCALE,
    targetLocale,
    only: staleFields,
  });

  // A failed or partial AI run returns source text. Writing it with fresh hashes would mark
  // untranslated copy as up to date, so leave the row stale and refuse.
  if (!translated.translated) {
    throw new ActionError("SERVICE_UNAVAILABLE", RETRANSLATE_UNAVAILABLE_MESSAGE);
  }

  // Overwrite only the drifted fields; keep the existing translation for the rest.
  // Re-snapshot ALL hashes — the row is now aligned with the current source.
  return updateCmsEntry({
    id,
    title: staleFields.includes("title") ? translated.title : undefined,
    // updateCmsEntry treats undefined as "leave unchanged"; a null translated SEO
    // (source has none) maps to undefined rather than clearing, matching the form.
    seoDescription: staleFields.includes("seoDescription")
      ? translated.seoDescription ?? undefined
      : undefined,
    content: staleFields.includes("content") ? translated.content : undefined,
    sourceContentHashes: currentHashes,
  });
}

// Clears the stale flag without changing content: re-snapshots the current source
// hashes onto the translation. Escape hatch for when an admin has reconciled the
// translation by hand and just wants the badge to go away.
export async function markCmsEntryTranslationReviewed(
  params: { id: string }
): Promise<CmsEntry | null> {
  const { id } = v.parse(v.object({ id: idField() }), params);

  const { translationEntry, currentHashes } = await loadTranslationWithSource(id);

  return snapshotSourceContentHashes(translationEntry.id, currentHashes);
}

/** An entry with the ids of its tags, so a caller does not read the entry again after a write. */
export type CmsEntryWithTagIds = CmsEntry & { tagIds: string[] };
