import { describe, expect, test } from "vitest";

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
  },
  constantsSource: 'export const API_KEY_PREFIX_LIVE = "acme_live_";',
  siteUrl: "https://app.acme.test",
};

describe("findProductionConfigProblems", () => {
  test("accepts a configuration that the fork changed", () => {
    expect(findProductionConfigProblems(ready)).toEqual([]);
  });

  test.each([
    ["an account var that differs", { vars: { ...ready.wrangler.vars, CLOUDFLARE_ACCOUNT_ID: "other" } }, "account_id"],
    ["a sender that is not allowed", { send_email: [] }, "allowed_sender_addresses"],
    ["a site without a route", { routes: [] }, "route"],
    ["queues that differ", { queues: { producers: [{ queue: "a" }], consumers: [{ queue: "b" }] } }, "different queues"],
  ])("reports %s", (_label, change, expected) => {
    const problems = findProductionConfigProblems({ ...ready, wrangler: { ...ready.wrangler, ...change } });

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(expected);
  });

  test("reports the template name", () => {
    const packageJson = { name: "cloudflare-workers-nextjs-saas-template" };

    expect(findProductionConfigProblems({ ...ready, packageJson })).toHaveLength(1);
  });
});
