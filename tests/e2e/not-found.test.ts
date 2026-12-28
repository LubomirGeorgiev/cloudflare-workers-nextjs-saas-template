import { expect, test } from "vitest";

import { fetchAppPath } from "./app-frame";
import { DEFAULT_MESSAGES } from "./auth-helpers";

const UNMATCHED_PATHS = ["/no-such-page", "/docs/no-such-page-exists"];

// React escapes the quotes of the payload that it writes into a script tag.
const FOOTER_IN_PAYLOAD = /\\"footer\\"/;

test.each(UNMATCHED_PATHS)("answers %s with a 404 inside the public menu and footer", async (path) => {
  const response = await fetchAppPath(path);
  const html = await response.text();

  expect(response.status).toBe(404);
  expect(html).toContain(DEFAULT_MESSAGES.NotFound.title);
  expect(html.match(/<nav\b/g) ?? []).not.toHaveLength(0);
  expect(html.match(/<footer\b/g)).toHaveLength(1);
});

// The root not-found boundary is in the payload of every page, so chrome in it is paid for on each
// render. The sign-in page has no footer of its own, so a footer there can only come from it.
test("does not ship the public footer on a page that has none", async () => {
  const response = await fetchAppPath("/sign-in");
  const html = await response.text();

  expect(response.status).toBe(200);
  expect(html).not.toMatch(/<footer\b/);
  expect(html).not.toMatch(FOOTER_IN_PAYLOAD);
});
