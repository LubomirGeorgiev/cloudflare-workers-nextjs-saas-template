import "server-only";

import { SITE_URL } from "@/constants";
import type { Locale } from "@/i18n/config";
import { localizedPathname } from "@/i18n/localized-pathname";

// Join strings, not `new URL(path, SITE_URL)`: an absolute path in `new URL` drops a base path in
// SITE_URL. `baseUrl` replaces SITE_URL when a caller must stay on the request host.
export function absoluteLocalizedUrl({
  pathname,
  locale,
  baseUrl = SITE_URL,
}: {
  pathname: string;
  locale: Locale;
  baseUrl?: string;
}): string {
  const siteUrl = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;

  return `${siteUrl}${localizedPathname({ pathname, locale })}`;
}
