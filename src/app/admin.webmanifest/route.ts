import { ADMIN_WEB_MANIFEST_CACHE_CONTROL } from "@/constants/cache-control";
import { DEFAULT_LOCALE, isEnabledLocale } from "@/i18n/config";
import { ADMIN_WEB_MANIFEST_LOCALE_PARAM, buildAdminWebManifest } from "@/lib/push/admin-web-app";

const MANIFEST_CONTENT_TYPE = "application/manifest+json; charset=utf-8";

// Public on purpose: it holds only the admin path and the app name. The admin layout links it.
export function GET(request: Request) {
  const requested = new URL(request.url).searchParams.get(ADMIN_WEB_MANIFEST_LOCALE_PARAM);
  const locale = isEnabledLocale(requested) ? requested : DEFAULT_LOCALE;

  return new Response(JSON.stringify(buildAdminWebManifest(locale)), {
    headers: {
      "Content-Type": MANIFEST_CONTENT_TYPE,
      "Cache-Control": ADMIN_WEB_MANIFEST_CACHE_CONTROL,
    },
  });
}
