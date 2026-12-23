import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import { parseWranglerConfig } from "./parse-wrangler.mjs";
import { findProductionConfigProblems } from "./production-config.mjs";

const ready = {
  packageJson: { name: "acme" },
  wrangler: {
    name: "acme",
    account_id: "account",
    routes: [{ pattern: "app.acme.test" }],
    vars: { CLOUDFLARE_ACCOUNT_ID: "account", EMAIL_FROM: "no-reply@acme.test", EMAIL_REPLY_TO: "help@acme.test" },
    queues: { producers: [{ queue: "acme-scheduler" }], consumers: [{ queue: "acme-scheduler" }] },
    send_email: [{ allowed_sender_addresses: ["no-reply@acme.test"] }],
    d1_databases: [{ database_id: "d1" }],
    kv_namespaces: [{ id: "kv" }],
    r2_buckets: [{ bucket_name: "acme" }],
  },
  constantsSource: constantsWithSiteUrl("https://app.acme.test"),
};
const packageJson = JSON.parse(readFileSync("package.json", "utf8"));
const isTemplateCheckout = packageJson.name === "cloudflare-workers-nextjs-saas-template";

function constantsWithSiteUrl(url) {
  return `export const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ||
  (process.env.NODE_ENV === "production" ? "${url}" : "http://localhost:3000")
export const API_KEY_PREFIX_LIVE = "acme_live_";`;
}

describe("findProductionConfigProblems", () => {
  test("accepts a configuration that the fork changed", () => {
    expect(findProductionConfigProblems(ready)).toEqual([]);
  });

  test.each([
    ["a route with a path", { routes: ["app.acme.test/*"] }],
    ["a wildcard route", { routes: [{ pattern: "*.acme.test/*", zone_name: "acme.test" }] }],
    ["a second queue", {
      queues: { producers: [{ queue: "a" }, { queue: "b" }], consumers: [{ queue: "b" }, { queue: "a" }] },
    }],
  ])("accepts %s", (_label, change) => {
    expect(findProductionConfigProblems({ ...ready, wrangler: { ...ready.wrangler, ...change } })).toEqual([]);
  });

  test.each([
    ["an account var that differs", { vars: { ...ready.wrangler.vars, CLOUDFLARE_ACCOUNT_ID: "other" } }, "account_id"],
    ["a sender that is not allowed", { send_email: [] }, "allowed_sender_addresses"],
    ["a site without a route", { routes: [] }, "no route"],
    ["a route of another host", { routes: ["www.acme.test/*"] }, "no route"],
    ["queues that differ", { queues: { producers: [{ queue: "a" }], consumers: [{ queue: "b" }] } }, "no consumer"],
  ])("reports %s", (_label, change, expected) => {
    expectOneProblem({ input: { ...ready, wrangler: { ...ready.wrangler, ...change } }, expected });
  });

  // The app uses this URL, not the Worker route, so a changed route must not hide it.
  test("reports the template site URL when only the route changed", () => {
    const constantsSource = constantsWithSiteUrl("https://demo.lubomirgeorgiev.com");
    const wrangler = { ...ready.wrangler, routes: ["demo.lubomirgeorgiev.com"] };

    expectOneProblem({ input: { ...ready, wrangler, constantsSource }, expected: "template domain" });
    expectOneProblem({
      input: { ...ready, constantsSource, siteUrlOverride: "https://app.acme.test" },
      expected: "template domain",
    });
  });

  test("a domain that only ends with the same letters is not the template domain", () => {
    const constantsSource = constantsWithSiteUrl("https://app.notlubomirgeorgiev.com");
    const wrangler = { ...ready.wrangler, routes: ["app.notlubomirgeorgiev.com"] };

    expect(findProductionConfigProblems({ ...ready, wrangler, constantsSource })).toEqual([]);
  });

  test.each(["", "not a url"])("reports the site URL %j and does not throw", (url) => {
    expectOneProblem({ input: { ...ready, constantsSource: constantsWithSiteUrl(url) }, expected: "site URL is missing" });
  });

  test("reports the template name", () => {
    expectOneProblem({
      input: { ...ready, packageJson: { name: "cloudflare-workers-nextjs-saas-template" } },
      expected: "package.json",
    });
  });

  // A changed template value must also change in the check, or the check finds nothing in a fork.
  test.runIf(isTemplateCheckout)("knows each value that the template ships", () => {
    const problems = findProductionConfigProblems({
      packageJson,
      wrangler: parseWranglerConfig(),
      constantsSource: readFileSync("src/constants.ts", "utf8"),
    });

    expect(problems.filter((problem) => problem.includes("still"))).toHaveLength(10);
  });
});

function expectOneProblem({ input, expected }) {
  const problems = findProductionConfigProblems(input);

  expect(problems).toHaveLength(1);
  expect(problems[0]).toContain(expected);
}
