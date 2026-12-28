import { expect, test, vi } from "vitest";

import { DEFAULT_LOCALE, type Locale } from "@/i18n/config";

vi.mock("server-only", () => ({}));
vi.mock("@/components/client-messages-provider", () => ({ ClientMessagesProvider: () => null }));
vi.mock("@/layouts/NavFooterLayout", () => ({ default: () => null }));

const NOT_FOUND = new Error("not found");
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw NOT_FOUND;
  },
}));

const { default: MarketingLayout } = await import("./layout");

function renderLayout(locale: string) {
  return MarketingLayout({ children: null, params: Promise.resolve({ locale: locale as Locale }) });
}

test("refuses a first path segment that is not a locale", async () => {
  await expect(renderLayout("api")).rejects.toBe(NOT_FOUND);
});

test("renders for an enabled locale", async () => {
  await expect(renderLayout(DEFAULT_LOCALE)).resolves.toBeTruthy();
});
