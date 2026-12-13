import type { OpenAPIV3_1 } from "openapi-types";

import { ADMIN_API_BASE_PATH, API_VERSION, SITE_NAME, SITE_URL } from "@/constants";
import type { AdminScope } from "@/lib/api/admin-scopes";

// Static parts of the internal OpenAPI document. Keep it apart from `src/api/openapi-document.ts`,
// so no shared code path can publish an admin path or scope in the public document. No `oauth2`
// entry: admin scopes are published in RFC 9728 metadata (see `worker-entrypoint.ts`).

// File-local: both readers of the name are below, and it is not part of any public contract.
const ADMIN_SECURITY_SCHEME_BEARER = "adminApiKey";

export const ADMIN_API_TAGS = {
  users: "Users",
  blockedEmails: "Blocked emails",
  teams: "Teams",
  oauthApps: "OAuth apps",
  cms: "CMS",
  system: "System",
  alerts: "Alerts",
  ingest: "Alert ingest",
} as const;

export function securityForAdminScope(scope: AdminScope): OpenAPIV3_1.SecurityRequirementObject[] {
  return [{ [ADMIN_SECURITY_SCHEME_BEARER]: [scope] }];
}

export function buildAdminApiInfo(): OpenAPIV3_1.InfoObject {
  return {
    title: `${SITE_NAME} internal admin API`,
    version: API_VERSION,
    description:
      `Internal admin API for ${SITE_NAME}. It is not part of the public API, and the public ` +
      "OpenAPI document, API catalog, and llms.txt do not list it. Authenticate with an API key " +
      "created in the admin panel, or with an OAuth access token. Only an admin who approves a " +
      "verified client gets an `admin:*` scope. Each request checks that the account is still an " +
      "admin, so a removed admin role stops access at once. Errors are RFC 9457 problem " +
      "documents with a stable `code`.",
  };
}

// Origin only, like the public document: every path key already carries `ADMIN_API_BASE_PATH`.
export function buildAdminApiServers(): OpenAPIV3_1.ServerObject[] {
  return [{ url: SITE_URL, description: `${SITE_NAME} (${ADMIN_API_BASE_PATH})` }];
}

export function buildAdminSecuritySchemes(): Record<string, OpenAPIV3_1.SecuritySchemeObject> {
  return {
    [ADMIN_SECURITY_SCHEME_BEARER]: {
      type: "http",
      scheme: "bearer",
      description:
        "An API key with an internal scope from the admin panel, or an OAuth access token with " +
        "an internal scope. Send it as `Authorization: Bearer <credential>`. Account settings " +
        "cannot create either. Only an admin who approves a verified client gets the OAuth grant.",
    },
  };
}

export function buildAdminApiTags(): OpenAPIV3_1.TagObject[] {
  return Object.values(ADMIN_API_TAGS).map((name) => ({ name }));
}
