import "server-only";

import { Hono } from "hono";

import { adminAlertRoutes } from "@/api/admin/routes/alerts";
import { adminBlockedEmailRoutes } from "@/api/admin/routes/blocked-emails";
import { adminCmsRoutes } from "@/api/admin/routes/cms";
import { adminIngestRoutes } from "@/api/admin/routes/ingest";
import { adminOAuthAppRoutes } from "@/api/admin/routes/oauth-apps";
import { adminSystemRoutes } from "@/api/admin/routes/system";
import { adminTeamRoutes } from "@/api/admin/routes/teams";
import { adminUserRoutes } from "@/api/admin/routes/users";
import { apiAuth } from "@/api/middleware/auth";
import { problemJsonErrorHandler, problemJsonNotFoundHandler } from "@/api/middleware/problem-json";
import { authedRateLimit } from "@/api/middleware/rate-limit";
import type { ApiApp, ApiEnv } from "@/api/types";
import { ADMIN_API_BASE_PATH } from "@/constants";

// The internal admin API: a separate Hono app, so it cannot share a document, scope type, or route
// table with the public API. It uses the same middleware as the public app. Do not add an
// `/openapi.json` route: the route-table audit expects every route here to use `adminOperation`.

// ---------------------------------------------------------------------------
// Extension seam for downstream projects.
//
// Mount your own internal routers here. Declare each route with `...adminOperation({ ... })` from
// `@/api/admin/operation`. It takes an `AdminScope` and mounts `assertAdminPrincipal`.
// ---------------------------------------------------------------------------
// oxlint-disable project/no-unused-module-exports -- Template extension point.
// fallow-ignore-next-line unused-export -- Intentionally empty until a fork mounts its own routes.
export function registerCustomAdminRoutes(__app: ApiApp): void {}
// oxlint-enable project/no-unused-module-exports

function createAdminApiApp(): ApiApp {
  const app = new Hono<ApiEnv>().basePath(ADMIN_API_BASE_PATH);

  app.onError(problemJsonErrorHandler);
  app.notFound(problemJsonNotFoundHandler);

  app.use("*", apiAuth);
  app.use("*", authedRateLimit);

  app.route("/", adminUserRoutes);
  app.route("/", adminBlockedEmailRoutes);
  app.route("/", adminTeamRoutes);
  app.route("/", adminOAuthAppRoutes);
  app.route("/", adminCmsRoutes);
  app.route("/", adminSystemRoutes);
  app.route("/", adminAlertRoutes);
  app.route("/", adminIngestRoutes);

  registerCustomAdminRoutes(app);

  return app;
}

export const adminApiApp = createAdminApiApp();
