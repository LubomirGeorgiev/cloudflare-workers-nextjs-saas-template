import { existsSync, globSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { parse } from "jsonc-parser";
import { describe, expect, test } from "vitest";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
// Every agent session loads this file, so each byte must earn its place. Before you raise the limit,
// try to turn the new rule into a lint, a type, or a test.
const MAX_ROOT_INSTRUCTION_BYTES = 4096;
const REMOVED_TOOLING = /\b(?:next (?:dev|build|start)|opennext)\b/i;
// A spec viewer ships megabytes of browser code. `/docs/api` renders on the server instead.
const SPEC_VIEWER_PACKAGE = /scalar|swagger-ui|redoc|rapidoc|stoplight/i;
const ENV_READ = /process\.env\.([A-Z][A-Z0-9_]*)/g;
// The runtime or the test runner sets these, so nobody configures them.
const RUNTIME_ENV_NAMES = ["NODE_ENV", "TEST_MODE", "TZ"];
const TEXT_FILE_GLOBS = [
  "*.{md,ts,json,jsonc}",
  "{src,tests,tools,scripts,docs,.agents,.github}/**/*.{md,ts,tsx,js,mjs,json,jsonc,sql,yml}",
];
const DOC_REFERENCE = /(?<![\w/.-])(?:\.\/)?((?:docs|\.agents|tools)\/[\w./-]+\.md)\b/g;

const packageJson = JSON.parse(readText("package.json"));
const dependencies: Record<string, string> = { ...packageJson.dependencies, ...packageJson.devDependencies };

describe("package.json", () => {
  test("pins `oxlint` and `@oxlint/plugins` to one exact version, because the plugin API has no semver", () => {
    expect(dependencies["@oxlint/plugins"]).toMatch(/^\d/);
    expect(dependencies["@oxlint/plugins"]).toBe(dependencies.oxlint);
  });

  test("runs Vinext, not Next.js or OpenNext", () => {
    const scripts: Record<string, string> = packageJson.scripts;

    expect(Object.entries(scripts).filter(([, command]) => REMOVED_TOOLING.test(command))).toEqual([]);
    expect(Object.keys(dependencies).filter((name) => /opennext/i.test(name))).toEqual([]);
  });

  test("has no API spec viewer", () => {
    expect(Object.keys(dependencies).filter((name) => SPEC_VIEWER_PACKAGE.test(name))).toEqual([]);
  });
});

test("every KV binding uses one namespace, so a fork provisions one and the prefix audit covers all keys", () => {
  const config = parse(readText("wrangler.jsonc"));
  const ids = config.kv_namespaces.map(({ id }: { id: string }) => id);

  expect(new Set(ids).size).toBe(1);
});

test("documents every variable that the app reads in `.env.example` or `wrangler.jsonc`", () => {
  const documented = new Set([
    ...RUNTIME_ENV_NAMES,
    ...[...readText(".env.example").matchAll(/^#?\s*([A-Z][A-Z0-9_]*)=/gm)].map(([, name]) => name),
    ...Object.keys(parse(readText("wrangler.jsonc")).vars),
  ]);
  const missing = globSync(["src/**/*.{ts,tsx}", "*.ts"], { cwd: REPO_ROOT })
    .filter((file) => !file.endsWith(".test.ts") && !file.endsWith(".config.ts"))
    .flatMap((file) => [...readText(file).matchAll(ENV_READ)].map(([, name]) => name))
    .filter((name) => !documented.has(name));

  expect([...new Set(missing)]).toEqual([]);
});

describe("instruction files", () => {
  test("keep the root instructions small", () => {
    expect(statSync(`${REPO_ROOT}/AGENTS.md`).size).toBeLessThanOrEqual(MAX_ROOT_INSTRUCTION_BYTES);
  });

  test("have no reference to a missing Markdown file", () => {
    const missing = globSync(TEXT_FILE_GLOBS, { cwd: REPO_ROOT }).flatMap((file) =>
      [...readText(file).matchAll(DOC_REFERENCE)]
        .filter(([, target]) => !existsSync(`${REPO_ROOT}/${target}`))
        .map(([, target]) => `${file}: ${target}`),
    );

    expect(missing).toEqual([]);
  });
});

function readText(path: string): string {
  return readFileSync(`${REPO_ROOT}/${path}`, "utf8");
}
