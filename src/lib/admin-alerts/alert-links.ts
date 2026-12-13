import "server-only";

import { DEFAULT_LOCALE } from "@/i18n/config";
import { selectAdminAlertPath } from "@/lib/admin-alerts/alert-rules";
import { absoluteLocalizedUrl } from "@/utils/i18n-urls";

/** The absolute URL of an admin page. The admin panel is English only, so the default locale is canonical. */
export function absoluteAdminUrl(pathname: string): string {
  return absoluteLocalizedUrl({ pathname, locale: DEFAULT_LOCALE });
}

/** The absolute URL of the page of one alert: the API `alertUrl`, the copy link, and the email link. */
export function selectAdminAlertUrl(alertId: string): string {
  return absoluteAdminUrl(selectAdminAlertPath(alertId));
}
