"use client";

import { useIsClient } from "usehooks-ts";

import { DEFAULT_TIME_ZONE, type Locale } from "@/i18n/config";
import { formatZonedDateTime } from "@/utils/format-date";

/**
 * The server does not know the zone of the browser, so it renders the time in UTC with the zone
 * name. After mount, the browser shows its own local time, so hydration still matches.
 */
export function ClientLocalTime({
  value,
  locale,
}: {
  value: Date | string | number;
  locale: Locale;
}) {
  const isClient = useIsClient();
  const date = new Date(value);

  return (
    <time dateTime={date.toISOString()}>
      {formatZonedDateTime({ date, locale, timeZone: isClient ? undefined : DEFAULT_TIME_ZONE })}
    </time>
  );
}
