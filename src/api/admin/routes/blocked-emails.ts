import "server-only";

import { Hono } from "hono";

import { ADMIN_API_TAGS } from "@/api/admin/openapi-document";
import { adminOperation } from "@/api/admin/operation";
import { apiValidator } from "@/api/middleware/problem-json";
import { jsonResponse } from "@/api/openapi";
import type { ApiEnv } from "@/api/types";
import {
  createBlockedEmail,
  deleteBlockedEmail,
  listBlockedEmails,
  type AdminBlockedEmail,
  type AdminBlockedEmailPage,
} from "@/lib/admin/blocked-emails";
import { requirePrincipal } from "@/lib/api/principal";
import { v } from "@/lib/validation";
import {
  adminBlockedEmailIdParamSchema,
  adminBlockedEmailListSchema,
  adminBlockedEmailSchema,
  adminCreateBlockedEmailSchema,
  adminListBlockedEmailsQuerySchema,
} from "@/schemas/api/admin.schema";
import { successSchema } from "@/schemas/api/common.schema";

function toBlockedEmailResponse(
  entry: AdminBlockedEmail,
): v.InferOutput<typeof adminBlockedEmailSchema> {
  return {
    id: entry.id,
    kind: entry.kind,
    value: entry.value,
    pattern: entry.pattern,
    reason: entry.reason,
    createdByUserId: entry.createdByUserId,
    createdAt: entry.createdAt.toISOString(),
  };
}

function toBlockedEmailListResponse(
  page: AdminBlockedEmailPage,
): v.InferOutput<typeof adminBlockedEmailListSchema> {
  return {
    entries: page.entries.map(toBlockedEmailResponse),
    totalCount: page.totalCount,
    page: page.page,
    pageSize: page.pageSize,
    totalPages: page.totalPages,
  };
}

// The blocklist stops new accounts only. To stop an existing account, ban it with `adminBanUser`.
// The tool descriptions say this, because agents confuse the two features.
export const adminBlockedEmailRoutes = new Hono<ApiEnv>()
  .get(
    "/blocked-emails",
    ...adminOperation({
      operationId: "adminListBlockedEmails",
      tags: [ADMIN_API_TAGS.blockedEmails],
      summary: "List the registration blocklist",
      description:
        "Lists the email patterns that cannot create an account, newest first. A pattern is an " +
        "exact address, a domain, or a domain with its subdomains. The blocklist does not affect " +
        "existing accounts.",
      scope: "admin:read",
      responses: {
        200: jsonResponse({
          description: "A page of blocklist entries.",
          schema: adminBlockedEmailListSchema,
        }),
      },
    }),
    apiValidator("query", adminListBlockedEmailsQuerySchema),
    async (c) => {
      return c.json(toBlockedEmailListResponse(await listBlockedEmails(c.req.valid("query"))));
    },
  )
  .post(
    "/blocked-emails",
    ...adminOperation({
      operationId: "adminCreateBlockedEmail",
      tags: [ADMIN_API_TAGS.blockedEmails],
      summary: "Block an email pattern from registering",
      description:
        "Adds one pattern to the registration blocklist and returns the entry. `pattern` must " +
        "have one of these forms:\n" +
        "- `spam@example.com`: that one address.\n" +
        "- `*@example.com`: every address at that domain.\n" +
        "- `*@*.example.com`: that domain and all of its subdomains.\n\n" +
        "Other forms are rejected, such as a bare domain or `ad*@example.com`. A matching address " +
        "cannot sign up (also with a passkey or Google) or get a team invitation. Existing " +
        "accounts that match are not affected: ban them one at a time with adminBanUser. Each " +
        "pattern can exist only once.",
      scope: "admin:write",
      responses: {
        200: jsonResponse({
          description: "The blocklist entry that was created.",
          schema: adminBlockedEmailSchema,
        }),
      },
    }),
    apiValidator("json", adminCreateBlockedEmailSchema),
    async (c) => {
      const entry = await createBlockedEmail({
        ...c.req.valid("json"),
        createdByUserId: requirePrincipal().userId,
      });

      return c.json(toBlockedEmailResponse(entry));
    },
  )
  .delete(
    "/blocked-emails/:id",
    ...adminOperation({
      operationId: "adminDeleteBlockedEmail",
      tags: [ADMIN_API_TAGS.blockedEmails],
      summary: "Remove a blocklist entry",
      description:
        "Deletes one blocklist entry. Addresses that it matched can register again.",
      scope: "admin:write",
      responses: {
        200: jsonResponse({ description: "The entry was removed.", schema: successSchema }),
      },
    }),
    apiValidator("param", adminBlockedEmailIdParamSchema),
    async (c) => {
      return c.json(await deleteBlockedEmail(c.req.valid("param")));
    },
  );
