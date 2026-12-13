import { ADMIN_USERS_LIST_PATH, SITE_NAME } from "@/constants";
import { SITE_LOGO } from "@/constants/logo";
import type { Locale } from "@/i18n/config";
import { localizedPathname } from "@/i18n/localized-pathname";

// The admin panel as an installed web app. iOS sends Web Push only to an app on the Home Screen,
// so the manifest and the push service worker must both cover the admin path of the locale.

/** A static file in public/. A dotted path never reaches the locale proxy. */
export const ADMIN_PUSH_SERVICE_WORKER_PATH = "/admin-push-sw.js";
/** The route in src/app/admin.webmanifest/. One manifest per locale, as the scope has the locale prefix. */
export const ADMIN_WEB_MANIFEST_PATH = "/admin.webmanifest";
export const ADMIN_WEB_MANIFEST_LOCALE_PARAM = "locale";
export const ADMIN_WEB_APP_SHORT_NAME = "Admin";

const LOGO_SVG_PATH = "/logo.svg";
const ADMIN_WEB_APP_BACKGROUND_COLOR = "#ffffff";
const ADMIN_WEB_APP_THEME_COLOR = "#ffffff";

/** The admin path in this locale: `/admin`, or `/es/admin`. The manifest and the worker use it as scope. */
export function selectAdminAppScope(locale: Locale): string {
  return localizedPathname({ pathname: ADMIN_USERS_LIST_PATH, locale });
}

export function selectAdminWebManifestHref(locale: Locale): string {
  return `${ADMIN_WEB_MANIFEST_PATH}?${new URLSearchParams({ [ADMIN_WEB_MANIFEST_LOCALE_PARAM]: locale })}`;
}

export function buildAdminWebManifest(locale: Locale): AdminWebManifest {
  const scope = selectAdminAppScope(locale);

  return {
    id: scope,
    name: `${SITE_NAME} ${ADMIN_WEB_APP_SHORT_NAME}`,
    short_name: ADMIN_WEB_APP_SHORT_NAME,
    start_url: scope,
    scope,
    display: "standalone",
    background_color: ADMIN_WEB_APP_BACKGROUND_COLOR,
    theme_color: ADMIN_WEB_APP_THEME_COLOR,
    icons: [
      { src: SITE_LOGO.pathname, sizes: `${SITE_LOGO.width}x${SITE_LOGO.height}`, type: "image/png" },
      { src: LOGO_SVG_PATH, sizes: "any", type: "image/svg+xml" },
    ],
  };
}

interface AdminWebManifest {
  id: string;
  name: string;
  short_name: string;
  start_url: string;
  scope: string;
  display: "standalone";
  background_color: string;
  theme_color: string;
  icons: { src: string; sizes: string; type: string }[];
}
