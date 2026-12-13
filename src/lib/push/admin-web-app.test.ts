import { describe, expect, test } from "vitest";

import { ADMIN_USERS_LIST_PATH } from "@/constants";
import { DEFAULT_LOCALE, ENABLED_LOCALES } from "@/i18n/config";
import { localizedPathname } from "@/i18n/localized-pathname";
import { shouldLocalizePathname } from "@/i18n/localized-paths";
import {
  ADMIN_PUSH_SERVICE_WORKER_PATH,
  ADMIN_WEB_MANIFEST_LOCALE_PARAM,
  ADMIN_WEB_MANIFEST_PATH,
  buildAdminWebManifest,
  selectAdminAppScope,
  selectAdminWebManifestHref,
} from "@/lib/push/admin-web-app";

const ORIGIN = "https://example.com";

describe("the admin web app", () => {
  // iOS sends Web Push only to a Home Screen app, and it opens `start_url` in the app only inside `scope`.
  test.each(ENABLED_LOCALES)("the %s manifest starts and stays on the admin path of its locale", (locale) => {
    const manifest = buildAdminWebManifest(locale);
    const adminPath = localizedPathname({ pathname: ADMIN_USERS_LIST_PATH, locale });

    expect(manifest.display).toBe("standalone");
    expect(manifest.scope).toBe(adminPath);
    expect(manifest.start_url.startsWith(manifest.scope)).toBe(true);
    expect(manifest.icons.length).toBeGreaterThan(0);
  });

  test.each(ENABLED_LOCALES)("the %s worker scope covers every admin page of the locale", (locale) => {
    const scope = selectAdminAppScope(locale);
    const adminPage = localizedPathname({ pathname: `${ADMIN_USERS_LIST_PATH}/alerts`, locale });

    expect(adminPage.startsWith(scope)).toBe(true);
    expect(localizedPathname({ pathname: ADMIN_USERS_LIST_PATH, locale }).startsWith(scope)).toBe(true);
  });

  // A script may control only its own directory and below, unless `Service-Worker-Allowed` says more.
  test("the worker script sits at the root, so no extra header is needed for any scope", () => {
    expect(ADMIN_PUSH_SERVICE_WORKER_PATH.lastIndexOf("/")).toBe(0);
  });

  test("the manifest link names the locale, and the locale proxy leaves both files alone", () => {
    const href = new URL(selectAdminWebManifestHref(DEFAULT_LOCALE), ORIGIN);

    expect(href.pathname).toBe(ADMIN_WEB_MANIFEST_PATH);
    expect(href.searchParams.get(ADMIN_WEB_MANIFEST_LOCALE_PARAM)).toBe(DEFAULT_LOCALE);
    expect(shouldLocalizePathname(ADMIN_WEB_MANIFEST_PATH)).toBe(false);
    expect(shouldLocalizePathname(ADMIN_PUSH_SERVICE_WORKER_PATH)).toBe(false);
  });
});
