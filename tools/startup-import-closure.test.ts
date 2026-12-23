import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";

import { collectStaticImportClosure } from "./startup-import-closure";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

interface StartupEntry {
  /** Repo-relative module the Worker evaluates before it can serve anything. */
  entry: string;
  /** Every source module that entry reaches by static import, itself included. */
  closure: readonly string[];
}

// The exact startup graph of each entry, declared rather than measured: adding a line here is how a
// change says "yes, every cold isolate should now evaluate this". Move a
// rare or heavy module behind `await import()` before you add it here.
const STARTUP_ENTRIES: readonly StartupEntry[] = [
  {
    entry: "worker-entrypoint.ts",
    closure: [
      "worker-entrypoint.ts",
      "src/constants.ts",
      // Import-free string constants: the entry stamps the edge cache policy and purge tag onto
      // the two metadata routes vinext hands back uncacheable, which it cannot do from behind an
      // `import()`. `cache-tags.ts` holds the tag names `src/utils/cache.ts` re-exports.
      "src/constants/cache-control.ts",
      "src/constants/cache-tags.ts",
      // The debug header the entry stamps, in its own leaf so `scripts/measure-ttfb.mjs` can import
      // it as plain Node; `cache-control.ts` re-exports it.
      "src/constants/edge-html-cache.ts",
      "src/constants/oauth.ts",
      // The one URL-only rule the proxy used to own: the disabled-i18n prefix collapse. It runs on
      // every request, so it cannot sit behind an `import()`.
      "src/i18n/config.ts",
      "src/i18n/locale-prefix.ts",
      "src/i18n/localized-paths.ts",
      // Two string constants and their catalog. The entry builds the internal endpoints' bearer
      // challenge and RFC 9728 document itself — it cannot do that from behind an `import()`,
      // because both are stamped on responses the provider has already produced.
      "src/lib/api/admin-scopes.ts",
      "src/lib/api/scopes.ts",
      // The cheap prefilter that decides whether to `import()` the edge HTML cache at all. Its own
      // module so the real gate calls it too, which is what keeps the prefilter a superset.
      "src/lib/edge/edge-html-cache-prefilter.ts",
      "src/lib/oauth/provider-config.ts",
      // Import-free: the prefix collapse lets a default-locale card URL pass.
      "src/lib/og/og-paths.ts",
      "src/utils/api-key-format.ts",
      "src/utils/cf-context-fields.ts",
      "src/utils/cms-image-source.ts",
      // Every handler registers the KV data cache. It imports only two Vinext shims that the built
      // startup chunk already holds; the adapter itself stays behind an `import()`.
      "src/utils/data-cache-scope.ts",
      // The import-free hash that bounds a long CMS cache tag in `cache-tags.ts`.
      "src/utils/hash.ts",
      "src/utils/random-token.ts",
      "src/utils/request-protocol.ts",
      // The one span helper. It imports only `cloudflare:workers`, which the runtime provides.
      "src/utils/trace.ts",
      "src/utils/trusted-client-ip.ts",
    ],
  },
  {
    entry: "src/proxy.ts",
    closure: [
      "src/proxy.ts",
      "src/constants.ts",
      "src/constants/oauth.ts",
      // The locale route itself: the pure decision and the resolver and prefix rule behind it. All
      // of it runs on every localized request.
      "src/i18n/config.ts",
      "src/i18n/locale-prefix.ts",
      "src/i18n/localized-pathname.ts",
      "src/i18n/localized-paths.ts",
      "src/i18n/middleware.ts",
      "src/i18n/resolve-locale.ts",
      // Import-free: the decision serves a default-locale card URL in place.
      "src/lib/og/og-paths.ts",
    ],
  },
  // Vinext registers these two as static imports in the entry's route table — the one exception to
  // metadata routes costing upload only.
  {
    entry: "src/app/sitemap.ts",
    closure: ["src/app/sitemap.ts"],
  },
  {
    entry: "src/app/robots.ts",
    closure: [
      "src/app/robots.ts",
      "src/constants.ts",
      "src/constants/oauth.ts",
      // Protected routes live under `app/[locale]`, so robots.txt needs one rule per served locale
      // and reaches the canonical prefix helper. Both modules are already on the proxy's closure,
      // so this entry adds nothing to a cold isolate.
      "src/i18n/config.ts",
      "src/i18n/localized-pathname.ts",
    ],
  },
];

interface ForbiddenSpecifier {
  /** Repo-relative path prefix (trailing slash) or exact file, matched against the closure. */
  specifier: string;
  /** What a cold isolate would evaluate if this ever joined the graph. */
  cost: string;
}

// Defense in depth behind the allowlists: the specific tails this codebase has already paid for
// once. Pasting a new closure in above without thinking still trips these.
const FORBIDDEN_MODULES: readonly ForbiddenSpecifier[] = [
  { specifier: "src/api/", cost: "the Hono app, every router, and the services behind them" },
  { specifier: "src/mcp/", cost: "the MCP SDK, which builds its protocol schema set at import time" },
  { specifier: "src/db/", cost: "the whole Drizzle schema" },
  { specifier: "src/lib/cms/", cost: "the CMS repositories" },
  { specifier: "src/lib/oauth/edge/", cost: "the KV rate-limiter chain" },
  { specifier: "src/lib/scheduler/", cost: "the scheduler job graph" },
  { specifier: "src/i18n/messages/", cost: "a ~66 KiB message catalog per locale" },
  { specifier: "src/app/build-sitemap.ts", cost: "the CMS repositories and the Drizzle schema" },
  { specifier: "src/lib/stripe.ts", cost: "the Stripe billing client" },
  { specifier: "src/utils/auth.ts", cost: "the session/D1 layer" },
  { specifier: "src/utils/email.tsx", cost: "the react-email renderer and every template" },
];

const FORBIDDEN_PACKAGES: readonly ForbiddenSpecifier[] = [
  { specifier: "@modelcontextprotocol/server", cost: "the MCP protocol schema set" },
  { specifier: "agents", cost: "the MCP agent runtime" },
  { specifier: "drizzle-orm", cost: "the query builder" },
  { specifier: "hono", cost: "the API framework" },
  { specifier: "hono-openapi", cost: "the API framework's spec layer" },
  { specifier: "stripe", cost: "the Stripe SDK" },
  { specifier: "ua-parser-js", cost: "the user-agent parser tables" },
];

function matchesSpecifier({ candidate, specifier }: { candidate: string; specifier: string }): boolean {
  return (
    candidate === specifier ||
    candidate.startsWith(specifier.endsWith("/") ? specifier : `${specifier}/`)
  );
}

function findForbidden({
  candidates,
  forbidden,
}: {
  candidates: ReadonlySet<string>;
  forbidden: readonly ForbiddenSpecifier[];
}): string[] {
  return [...candidates].flatMap((candidate) =>
    forbidden
      .filter((rule) => matchesSpecifier({ candidate, specifier: rule.specifier }))
      .map((rule) => `${candidate} — pulls in ${rule.cost}`)
  );
}

// This is the guard the doc's "walk the closure" procedure never had: every `await import()` on a
// startup path is load-bearing, and nothing else notices when one turns back into a static import.
describe.each(STARTUP_ENTRIES)("startup import closure of $entry", ({ entry, closure }) => {
  const { modules, packages } = collectStaticImportClosure({ entries: [entry], repoRoot: REPO_ROOT });

  test("reaches exactly the modules declared for it", () => {
    expect([...modules].sort()).toEqual([...closure].sort());
  });

  test("reaches no module that must stay behind an import()", () => {
    expect(findForbidden({ candidates: modules, forbidden: FORBIDDEN_MODULES })).toEqual([]);
  });

  test("reaches no package that must stay behind an import()", () => {
    expect(findForbidden({ candidates: packages, forbidden: FORBIDDEN_PACKAGES })).toEqual([]);
  });
});

// The positive control the assertions above cannot give themselves: they only prove absence, which
// is also what a walker that silently parses nothing would report.
describe("collectStaticImportClosure", () => {
  const fixtureRoot = mkdtempSync(join(tmpdir(), "startup-closure-"));

  function writeFixture(path: string, source: string): void {
    const target = join(fixtureRoot, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, source);
  }

  writeFixture(
    "entry.ts",
    [
      `import "./side-effect";`,
      `import type { Erased } from "./type-only";`,
      `import { value } from "./static-dep";`,
      `export { reexported } from "./reexport";`,
      `import bare from "some-package";`,
      `export const load = async () => (await import("./dynamic")).lazy;`,
      `export const used = [value, bare, load] as unknown as Erased;`,
    ].join("\n")
  );
  writeFixture("side-effect.ts", "globalThis.touched = true;");
  writeFixture("type-only.ts", "export interface Erased { a: string }");
  writeFixture("static-dep.ts", `export { value } from "@/aliased";`);
  writeFixture("src/aliased.ts", "export const value = 1;");
  writeFixture("reexport/index.ts", "export const reexported = 2;");
  writeFixture("dynamic.ts", "export const lazy = 3;");

  const { modules, packages } = collectStaticImportClosure({
    entries: ["entry.ts"],
    repoRoot: fixtureRoot,
  });

  test("follows side-effect, named, re-exported, and @/-aliased static imports", () => {
    expect([...modules].sort()).toEqual([
      "entry.ts",
      "reexport/index.ts",
      "side-effect.ts",
      "src/aliased.ts",
      "static-dep.ts",
    ]);
  });

  test("skips import() and erased type-only imports, and does not walk into packages", () => {
    expect([...packages]).toEqual(["some-package"]);
  });

  test("throws rather than silently skipping a relative import it cannot resolve", () => {
    writeFixture("broken.ts", `import { gone } from "./missing";`);

    expect(() =>
      collectStaticImportClosure({ entries: ["broken.ts"], repoRoot: fixtureRoot })
    ).toThrow(/Unresolvable static import/);
  });
});
