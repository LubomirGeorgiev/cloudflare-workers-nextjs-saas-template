import "server-only";

import { eq, sql } from "drizzle-orm";

import type { CollectionsUnion } from "@/../cms.config";
import { getDB } from "@/db";
import { cmsEntryTable, type CmsEntry } from "@/db/schema";

// A small index over `cms_entry` for the internal admin API, over all statuses and locales. It does
// not use `getFreshCmsCollection`, which filters by locale and would bring the TipTap tree into the
// API bundle and the OpenAPI generator. Publishing stays in `entry/publishing.ts`.

type AdminCmsEntrySummary = Pick<
  CmsEntry,
  "id" | "collection" | "slug" | "title" | "status" | "locale" | "publishedAt" | "updatedAt"
>;

interface AdminCmsEntryPage {
  entries: AdminCmsEntrySummary[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export async function listAdminCmsEntries({
  collectionSlug,
  page,
  pageSize,
}: {
  collectionSlug: CollectionsUnion;
  page: number;
  pageSize: number;
}): Promise<AdminCmsEntryPage> {
  const db = getDB();

  const [[{ count }], entries] = await Promise.all([
    db
      .select({ count: sql<number>`count(*)` })
      .from(cmsEntryTable)
      .where(eq(cmsEntryTable.collection, collectionSlug)),
    db.query.cmsEntryTable.findMany({
      columns: {
        id: true,
        collection: true,
        slug: true,
        title: true,
        status: true,
        locale: true,
        publishedAt: true,
        updatedAt: true,
      },
      where: { collection: collectionSlug },
      orderBy: { createdAt: "desc" },
      limit: pageSize,
      offset: (page - 1) * pageSize,
    }),
  ]);

  return {
    entries,
    totalCount: count,
    page,
    pageSize,
    totalPages: Math.ceil(count / pageSize),
  };
}
