import { describe, expect, test } from "vitest";

import { DEFAULT_LOCALE, DEFAULT_TIME_ZONE, LOCALES } from "@/i18n/config";
import { formatDate, formatDateTime, formatLongDateTime, formatZonedDateTime } from "./format-date";

// Locale-specific wording is Intl's job, so assert the parts every locale must render rather
// than one locale's exact copy. The comparison locale is derived, so a renamed or removed
// locale skips the test instead of failing to type-check.
const ALTERNATE_LOCALE = LOCALES.find((locale) => locale !== DEFAULT_LOCALE);
const DATE = new Date("2024-06-15T12:00:00.000Z");

describe("formatDate", () => {
  test("renders the day, year, and a month name for the default locale", () => {
    const formatted = formatDate(DATE, DEFAULT_LOCALE);

    expect(formatted).toContain("15");
    expect(formatted).toContain("2024");
    expect(formatted).toMatch(/\p{L}/u);
  });

  test.skipIf(!ALTERNATE_LOCALE)("formats differently per locale", () => {
    const alternate = formatDate(DATE, ALTERNATE_LOCALE!);

    expect(alternate).toContain("15");
    expect(alternate).not.toBe(formatDate(DATE, DEFAULT_LOCALE));
  });
});

describe("formatDateTime", () => {
  test("includes the year for the default locale", () => {
    expect(formatDateTime(DATE, DEFAULT_LOCALE)).toContain("2024");
  });

  test.skipIf(!ALTERNATE_LOCALE)("formats differently per locale", () => {
    const alternate = formatDateTime(DATE, ALTERNATE_LOCALE!);

    expect(alternate).toContain("2024");
    expect(alternate).not.toBe(formatDateTime(DATE, DEFAULT_LOCALE));
  });
});

// A legal notice states a time, so the reader must see which zone it is in.
describe("formatLongDateTime", () => {
  test.each(LOCALES)("names the time zone in %s", (locale) => {
    const zoneName = new Intl.DateTimeFormat(locale, { timeZone: DEFAULT_TIME_ZONE, timeZoneName: "short" })
      .formatToParts(DATE)
      .find((part) => part.type === "timeZoneName")?.value;

    expect(zoneName).toBeTruthy();
    expect(formatLongDateTime({ date: DATE, locale })).toContain(zoneName);
    expect(formatLongDateTime({ date: DATE, locale })).toContain("2024");
  });
});

// The device card shows the time in the zone of the browser, so the text must name that zone.
describe("formatZonedDateTime", () => {
  test("names the zone it formats in", () => {
    const zone = "Asia/Bangkok";
    const zoneName = new Intl.DateTimeFormat(DEFAULT_LOCALE, { timeZone: zone, timeZoneName: "short" })
      .formatToParts(DATE)
      .find((part) => part.type === "timeZoneName")?.value;

    expect(zoneName).toBeTruthy();
    expect(formatZonedDateTime({ date: DATE, locale: DEFAULT_LOCALE, timeZone: zone })).toContain(zoneName);
  });

  test("moves the hour with the zone", () => {
    const utc = formatZonedDateTime({ date: DATE, locale: DEFAULT_LOCALE, timeZone: DEFAULT_TIME_ZONE });
    const bangkok = formatZonedDateTime({ date: DATE, locale: DEFAULT_LOCALE, timeZone: "Asia/Bangkok" });

    expect(bangkok).not.toBe(utc);
  });
});
