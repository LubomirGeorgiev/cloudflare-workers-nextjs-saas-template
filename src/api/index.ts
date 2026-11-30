import "server-only";

import { Hono } from "hono";

import { apiAuth } from "@/api/middleware/auth";
import { problemJsonErrorHandler, problemJsonNotFoundHandler } from "@/api/middleware/problem-json";
import { authedRateLimit } from "@/api/middleware/rate-limit";
import { apiKeyRoutes } from "@/api/routes/api-keys";
import { billingRoutes } from "@/api/routes/billing";
import { credentialRoutes } from "@/api/routes/credential";
import { invitationRoutes } from "@/api/routes/invitations";
import { memberRoutes } from "@/api/routes/members";
import { meRoutes } from "@/api/routes/me";
import { teamRoutes } from "@/api/routes/teams";
import type { ApiApp, ApiEnv } from "@/api/types";
import { API_OPENAPI_SPEC_METHODS, API_V1_BASE_PATH } from "@/constants";

const OPENAPI_ROUTE = "/openapi.json";

// ---------------------------------------------------------------------------
// Extension seam for downstream projects.
//
// Mount your own routers here (`app.route("/", myRoutes)`). They get bearer auth, rate limiting,
// and problem+json errors. Declare each route with `...apiOperation({ ... })` from
// `@/api/operation`, before its validators. A test checks the route table for it.
// ---------------------------------------------------------------------------
// oxlint-disable project/no-unused-module-exports -- Template extension point.
// fallow-ignore-next-line unused-export -- Intentionally empty until a fork mounts its own routes.
export function registerCustomRoutes(__app: ApiApp): void {}
// oxlint-enable project/no-unused-module-exports

function createApiApp(): ApiApp {
  const app = new Hono<ApiEnv>().basePath(API_V1_BASE_PATH);

  app.onError(problemJsonErrorHandler);
  app.notFound(problemJsonNotFoundHandler);

  // Keep this before the auth middleware, so the document stays public. Hono applies middleware
  // only to routes added after it. The methods match the Worker's edge fast path.
  app.on([...API_OPENAPI_SPEC_METHODS], OPENAPI_ROUTE, async () => {
    // Lazy so this app never statically reaches the document the generator builds *from* this app,
    // and so no other route evaluates those bytes.
    const { apiDocumentResponse } = await import("@/api/generated-document");

    return apiDocumentResponse();
  });

  app.use("*", apiAuth);
  app.use("*", authedRateLimit);

  app.route("/", credentialRoutes);
  app.route("/", meRoutes);
  app.route("/", teamRoutes);
  app.route("/", memberRoutes);
  app.route("/", invitationRoutes);
  app.route("/", billingRoutes);
  app.route("/", apiKeyRoutes);

  registerCustomRoutes(app);

  return app;
}

export const apiApp = createApiApp();
