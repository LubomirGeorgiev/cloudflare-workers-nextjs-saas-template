"use server";

import { actionClient } from "@/lib/safe-action";
import { requireAdmin } from "@/utils/auth";
import { RATE_LIMITS } from "@/utils/with-rate-limit";
import { withUserRateLimit } from "@/utils/with-user-rate-limit";
import {
  deleteCmsMedia,
  getCmsMediaByBucketKey,
  getCmsMediaDetails,
  listCmsMedia,
  updateCmsMedia,
} from "@/lib/cms/cms-media";
import { withCmsCachePurgeReport } from "@/lib/cms/cms-cache-purge-report";
import {
  cmsMediaBucketKeySchema,
  cmsMediaIdSchema,
  listCmsMediaSchema,
  updateCmsMediaSchema,
} from "@/schemas/cms-media.schema";

export const listCmsMediaAction = actionClient
  .metadata({ actionName: "listCmsMediaAction" })
  .inputSchema(listCmsMediaSchema)
  .action(async ({ parsedInput: input }) => {
    await requireAdmin();

    const { page, limit } = input;
    const { media, total } = await listCmsMedia({ page, limit });

    return {
      media,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
      },
    };
  });

export const getCmsMediaDetailsAction = actionClient
  .metadata({ actionName: "getCmsMediaDetailsAction" })
  .inputSchema(cmsMediaIdSchema)
  .action(async ({ parsedInput: input }) => {
    await requireAdmin();

    return getCmsMediaDetails({ mediaId: input.mediaId });
  });

export const updateCmsMediaAction = actionClient
  .metadata({ actionName: "updateCmsMediaAction" })
  .inputSchema(updateCmsMediaSchema)
  .action(({ parsedInput: input }) => withCmsCachePurgeReport(async () => {
    await requireAdmin();

    return { success: true, media: await updateCmsMedia(input) };
  }));

export const getCmsMediaByBucketKeyAction = actionClient
  .metadata({ actionName: "getCmsMediaByBucketKeyAction" })
  .inputSchema(cmsMediaBucketKeySchema)
  .action(async ({ parsedInput: input }) => {
    await requireAdmin();

    return getCmsMediaByBucketKey({ bucketKey: input.bucketKey });
  });

export const deleteCmsMediaAction = actionClient
  .metadata({ actionName: "deleteCmsMediaAction" })
  .inputSchema(cmsMediaIdSchema)
  .action(async ({ parsedInput: input }) => {
    return withUserRateLimit(() => withCmsCachePurgeReport(async () => {
      await requireAdmin();

      await deleteCmsMedia({ mediaId: input.mediaId });

      return { success: true };
    }), RATE_LIMITS.SETTINGS);
  });
