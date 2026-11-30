import "server-only";

import { adminApiDocumentResponse } from "@/api/admin/generated-document";
import { INTERNAL_API_DOCUMENT_CACHE_CONTROL } from "@/constants/cache-control";
import { ActionError } from "@/lib/action-error";
import { assertAnyAdminPrincipal, isLiveAdmin } from "@/lib/admin/admin-principal";
import { actionErrorToProblem, toProblemResponse } from "@/lib/api/errors";
import { principalFromBearerProps } from "@/lib/oauth/bearer-props";
import { getSessionFromRequestCookies } from "@/utils/auth";

// Two entry points for `ADMIN_API_OPENAPI_PATH`. The OAuth provider returns 401 for a cookie-only
// request, so `worker-entrypoint.ts` calls the cookie handler on that 401 and the bearer handler
// otherwise. This is not a Hono route, so the route-table audit has no exceptions.

const MISSING_CREDENTIAL = "The internal API document requires an authenticated administrator.";
const NOT_ADMIN = "This session is not an administrator session.";

// Errors use the document's cache directive too. They depend on the credential, so no cache may
// store them.
function refuse({ request, error }: { error: unknown; request: Request }): Response {
  const problem = actionErrorToProblem({ error, request });

  problem.headers["cache-control"] = INTERNAL_API_DOCUMENT_CACHE_CONTROL;

  return toProblemResponse(problem);
}

/**
 * The error for a method that never serves the document. It replaces the provider's 401, whose
 * `WWW-Authenticate` challenge names this path, so no method reveals the endpoint.
 */
export function adminOpenApiRefusalResponse(request: Request): Response {
  return refuse({ request, error: new ActionError("NOT_AUTHORIZED", MISSING_CREDENTIAL) });
}

/** Cookie handler. `isLiveAdmin` reads D1, so a demoted admin loses access at once. */
export async function adminOpenApiCookieResponse(request: Request): Promise<Response> {
  const session = await getSessionFromRequestCookies(request);

  if (!session) {
    return adminOpenApiRefusalResponse(request);
  }

  if (!(await isLiveAdmin(session.userId))) {
    return refuse({ request, error: new ActionError("FORBIDDEN", NOT_ADMIN) });
  }

  return adminApiDocumentResponse();
}

/** Bearer door. Any `admin:*` scope reads the document: a write-only key is mintable and must see it. */
// fallow-ignore-next-line unused-export -- Reached through a lazy `import()` in worker-entrypoint.ts.
export async function adminOpenApiBearerResponse({
  props,
  request,
}: {
  props: unknown;
  request: Request;
}): Promise<Response> {
  try {
    const principal = await principalFromBearerProps(props);

    if (!principal) {
      throw new ActionError("NOT_AUTHORIZED", MISSING_CREDENTIAL);
    }

    await assertAnyAdminPrincipal({ principal });

    return adminApiDocumentResponse();
  } catch (error) {
    return refuse({ request, error });
  }
}
