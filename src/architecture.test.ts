/// <reference types="vite/client" />

import { describe, expect, test } from "vitest";

// Rules about which module may do something. Each row holds the reason, so a failure explains itself.
const sources = Object.entries(
  import.meta.glob<string>(["./**/*.{ts,tsx}", "!./**/*.test.{ts,tsx}"], {
    eager: true,
    import: "default",
    query: "?raw",
  }),
).map(([file, source]) => ({ file: file.replace(/^\.\//, "src/"), source }));

const ROOT_LAYOUT = "src/app/[locale]/layout.tsx";
const CONTAINER_CLASS = /(?<![\w@/-])container(?![\w/:-])/;
const CLASS_NAME_STRING = /className=(?:"([^"]*)"|\{cn\(\s*"([^"]*)")/g;

interface OwnedPattern {
  rule: string;
  pattern: RegExp;
  owners: string[];
}

const OWNED_PATTERNS: OwnedPattern[] = [
  {
    rule: "Only `setUserRole` writes `user.role`: it also revokes the internal keys, grants, and devices of a demoted admin.",
    pattern: /update\(userTable\)\s*\.set\(\{\s*role\b/,
    owners: ["src/lib/admin/users.ts"],
  },
  {
    rule: "Only the ban service writes `user.bannedAt`: a ban must also revoke every credential, in a fixed order.",
    pattern: /\.set\(\{\s*bannedAt\b/,
    owners: ["src/lib/admin/user-ban.ts"],
  },
  {
    rule: "Sign an existing user in with `createSessionUnlessBanned`. `createAndStoreSession` checks no ban, so only the branch that creates the user may call it.",
    pattern: /\bcreateAndStoreSession\(/,
    owners: ["src/utils/auth.ts", "src/app/[locale]/(auth)/sso/google/callback/google-callback.action.ts"],
  },
  {
    rule: "Write a session only through `src/utils/auth.ts`, which checks the ban.",
    pattern: /\bcreateKVSession\(/,
    owners: ["src/utils/auth.ts", "src/utils/kv-session.ts"],
  },
  {
    rule: "Write the locale cookie only for an explicit choice. `src/i18n/locale-cookie.ts` names the writers.",
    pattern: /\b(?:writeLocaleCookie|buildLocaleCookieValue)\(/,
    owners: ["src/hooks/use-navigate-after-auth.ts", "src/i18n/locale-cookie.client.ts", "src/i18n/locale-cookie.ts"],
  },
  {
    rule: "Build a navigation memo with `createNavigationMemo`: it registers the clear that a CMS publish calls.",
    pattern: /\bmemoForMs(?:<|\()/,
    owners: ["src/lib/cms/navigation-memos.ts", "src/utils/memo-for-ms.ts"],
  },
  {
    rule: "Put the result of a span in `app.<area>.outcome`, so a query can group one area by one key.",
    pattern: /OUTCOME_ATTRIBUTE\w* = "(?!app\.[a-z_.]+\.outcome")/,
    owners: [],
  },
  {
    rule: "Pass `cancelParamsForStatus(status)` to the cancel. With no parameters Stripe deletes pending prorations, which the customer owes. Only an `incomplete` subscription that nobody used needs none.",
    pattern: /subscriptions\.cancel\([^,()]*\)/,
    owners: [
      "src/app/[locale]/(app)/(dashboard)/dashboard/teams/[teamSlug]/billing/billing.actions.ts",
      "src/lib/teams/trial-subscription.ts",
    ],
  },
  {
    rule: "Declare a route with `apiOperation` or `adminOperation`: a bare `describeRoute` enforces no scope or audience.",
    pattern: /\bdescribeRoute\(/,
    owners: ["src/api/operation.ts", "src/api/admin/operation.ts"],
  },
  {
    rule: "Split a list with `chunk`, or run it with `mapInBatches`. A private chunk loop is a second copy of the rule.",
    pattern: /for \(let \w+ = 0; \w+ < [\w.]+\.length; \w+ \+= (?!1\))/,
    owners: [
      "src/utils/chunk.ts",
      // Older loops. Do not add a file here.
      "src/app/build-sitemap.ts",
      "src/lib/cloudflare-api.ts",
      "src/lib/cms/cms-search.ts",
      "src/lib/cms/translate-entry.ts",
      "src/lib/teams/team-roles.ts",
    ],
  },
  {
    rule: "Never vary a response on `Accept-Language` or `Cookie`: each distinct value becomes its own cached render.",
    pattern: /vary["']?\s*[,:]\s*["'`][^"'`]*(?:accept-language|cookie)/i,
    owners: [],
  },
  {
    rule: "A cached page skips the locale redirect, so the first visitor picks the language for everyone. Cache the data in KV with `setCacheScope`.",
    pattern: /export const (?:revalidate\b|dynamic = ["']force-static["'])/,
    owners: [],
  },
];

describe("one owner per rule", () => {
  test.each(OWNED_PATTERNS)("$rule", ({ rule, pattern, owners }) => {
    const users = sources.filter(({ source }) => pattern.test(source)).map(({ file }) => file).sort();

    // The rule text goes into the diff, so a failure explains itself. An owner that no longer matches
    // makes its row check nothing, so that fails too.
    expect({ rule, users }).toEqual({ rule, users: [...owners].sort() });
  });
});

describe("root layout", () => {
  test("is the only one, so the locale segment sets <html lang> and no crossing reloads the page", () => {
    expect(sources.map(({ file }) => file).filter((file) => /^src\/app\/layout\.tsx?$/.test(file))).toEqual([]);
  });

  test("renders every page on each request", () => {
    const rootLayout = sources.find(({ file }) => file === ROOT_LAYOUT);

    expect(rootLayout?.source).toContain('export const dynamic = "force-dynamic"');
  });
});

test("directory names are lowercase with dashes", () => {
  const segments = sources.flatMap(({ file }) => file.split("/").slice(1, -1));
  const plainSegments = segments.filter((segment) => !segment.startsWith("["));

  expect([...new Set(plainSegments)].filter((segment) => !/^(?:_?[a-z0-9.-]+|\([a-z0-9-]+\))$/.test(segment))).toEqual([]);
});

test("only a cached function reads from a D1 replica, because a replica can lag the last write", () => {
  const offenders = sources
    .filter(({ file }) => file !== "src/db/index.ts")
    .flatMap(({ file, source }) =>
      [...source.matchAll(/getReadReplicaDB\(\)/g)]
        .map(({ index }) => source.slice(source.slice(0, index).search(/function (?!.*function )[^]*$/), index))
        .filter((functionBody) => !functionBody.includes('"use cache: remote"'))
        .map(() => file),
    );

  expect(offenders).toEqual([]);
});

test("the internal ban reason never reaches the email or its queue payload", () => {
  const notice = sources.filter(({ file }) => ["src/utils/email.tsx", "src/lib/scheduler/jobs.ts"].includes(file));

  expect(notice).toHaveLength(2);
  expect(notice.filter(({ source }) => source.includes("internalReason")).map(({ file }) => file)).toEqual([]);
});

test("every `container` class also has `mx-auto`, because Tailwind does not center it", () => {
  const offenders = sources.flatMap(({ file, source }) =>
    [...source.matchAll(CLASS_NAME_STRING)]
      .map(([, plain, merged]) => plain ?? merged ?? "")
      .filter((classes) => CONTAINER_CLASS.test(classes) && !classes.includes("mx-auto"))
      .map((classes) => `${file}: ${classes}`),
  );

  expect(offenders).toEqual([]);
});
