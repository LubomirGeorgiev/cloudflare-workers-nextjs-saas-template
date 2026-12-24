import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

interface RuleCase {
  rule: string;
  valid: string[];
  invalid: string[];
}

// The real oxlint parses these, so a change of its AST or plugin API fails here and not in silence.
const CASES: RuleCase[] = [
  {
    rule: "kv-put-requires-ttl",
    valid: [
      "await kv.put(key, value, { expirationTtl: 60 });",
      "await env.KV_STORE.put(key, value, { metadata, expiration });",
      "await env.KV_STORE.put(key, value, options);",
      "await env.KV_STORE.put(key, value, { ...ttl });",
      "await env.MEDIA_BUCKET.put(key, value);",
      "await caches.default.put(request, response);",
      "const store = env.MEDIA_BUCKET; await store.put(key, value);",
    ],
    invalid: [
      "await kv.put(key, value);",
      "await env.KV_STORE.put(key, value);",
      "await workerEnv.OAUTH_KV.put(key, value, { metadata });",
      "await sessionKv.put(key, value, {});",
      "const store = env.KV_STORE; await store.put(key, value);",
    ],
  },
  {
    rule: "no-class-or-enum",
    valid: ["class ApiError extends Error {}", "class A extends ActionError {}", "const A = { B: 'b' } as const;"],
    invalid: ["class Service {}", "const S = class {};", "enum A { B }", "const enum A { B }"],
  },
  {
    rule: "refresh-only-next-router",
    valid: [
      "import { useRouter } from 'next/navigation'; const router = useRouter(); router.refresh();",
      "import { useRouter } from '@/i18n/navigation'; const router = useRouter(); router.push('/a');",
      "import { useRouter as useNext } from 'next/navigation'; import { useRouter } from '@/i18n/navigation'; function A() { const router = useNext(); router.refresh(); } function B() { const router = useRouter(); router.push('/a'); }",
    ],
    invalid: [
      "import { useRouter } from 'next/navigation'; const router = useRouter(); router.push('/a');",
      "import { useRouter as useNext } from 'next/navigation'; const r = useNext(); r.replace('/a');",
    ],
  },
  {
    rule: "replica-read-needs-cache",
    valid: [
      "async function a() { 'use cache: remote'; return getReadReplicaDB(); }",
      "const a = async () => { 'use cache: remote'; return getReadReplicaDB(); };",
      "async function a() { 'use cache: remote'; return ids.map(() => getReadReplicaDB()); }",
    ],
    invalid: [
      "async function a() { 'use cache: remote'; return getReadReplicaDB(); } async function b() { return getReadReplicaDB(); }",
      "async function a() { 'use cache: remote'; } const b = () => getReadReplicaDB();",
      "async function a() { 'use cache'; return getReadReplicaDB(); }",
    ],
  },
  {
    rule: "brace-body-on-own-line",
    valid: ["if (a) {\n  b();\n}", "if (a) {}", "for (const a of b) {\n  c();\n}"],
    invalid: ["if (a) {b();}", "if (a) {\n  b();\n} else { c(); }", "for (const a of b) { c(); }", "while (a) { b(); }"],
  },
  {
    rule: "named-object-params",
    valid: [
      "function a(b: string) {}",
      "function a({ b, c }: Props) {}",
      "list.map(function (item, index) {});",
      "const a = (b: string, c: string) => {};",
      "async function a(b: string, c: string) {\n  'use cache: remote';\n}",
    ],
    invalid: ["function a(b: string, c: string) {}", "export async function a(b = 1, ...c: string[]) {}"],
  },
  {
    rule: "no-d1-transaction",
    valid: ["await db.batch([a, b]);", "editor.view.state.transaction(a);"],
    invalid: ["await db.transaction(async (tx) => {});", "await getDB().transaction(run);"],
  },
  {
    rule: "no-import-in-loop",
    valid: [
      "const { a } = await import('./a');\nfor (const b of c) {\n  a(b);\n}",
      "for (const b of c) {\n  run(() => import('./a'));\n}",
    ],
    invalid: ["for (const b of c) {\n  await import('./a');\n}", "while (b) {\n  await import('./a');\n}"],
  },
  {
    rule: "server-only-for-bindings",
    valid: [
      "import 'server-only'; import { env } from 'cloudflare:workers';",
      "'use server'; import { getDB } from '@/db';",
      "import type { Database } from '@/db';",
    ],
    invalid: ["import { env } from 'cloudflare:workers';", "import { getDB } from '@/db';"],
  },
  {
    rule: "max-comment-lines",
    valid: ["// 1\n// 2\n// 3\na();", "/**\n * 1\n * 2\n * 3\n */\na();", "// 1\n// 2\na();\n// 3\n// 4"],
    invalid: ["// 1\n// 2\n// 3\n// 4\na();", "/**\n * 1\n * 2\n * 3\n * 4\n */\na();"],
  },
];

// The macOS temp folder is a symlink, and oxlint matches no `overrides` path through a symlink.
const directory = realpathSync(mkdtempSync(path.join(tmpdir(), "project-rules-")));
const reportedFiles = lintAllCases();

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe.each(CASES)("$rule", ({ rule, valid, invalid }) => {
  it.each(valid.map((code, index) => ({ code, index })))("accepts $code", ({ index }) => {
    expect(reportedFiles).not.toContain(`${rule}/valid-${index}.ts`);
  });

  it.each(invalid.map((code, index) => ({ code, index })))("reports $code", ({ index }) => {
    expect(reportedFiles).toContain(`${rule}/invalid-${index}.ts`);
  });
});

// One process for all cases: an oxlint start costs more than the lint of every file here.
function lintAllCases(): string[] {
  for (const { rule, valid, invalid } of CASES) {
    mkdirSync(path.join(directory, rule));
    writeCases({ rule, kind: "valid", codes: valid });
    writeCases({ rule, kind: "invalid", codes: invalid });
  }

  const configPath = path.join(directory, ".oxlintrc.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      jsPlugins: [path.join(REPO_ROOT, "tools/oxlint-rules/index.js")],
      categories: { correctness: "off" },
      overrides: CASES.map(({ rule }) => ({ files: [`${rule}/**`], rules: { [`project/${rule}`]: "error" } })),
    }),
  );

  const { stdout } = spawnSync(
    process.execPath,
    [path.join(REPO_ROOT, "node_modules/oxlint/bin/oxlint"), "-c", configPath, "-f", "json", "."],
    { cwd: directory, encoding: "utf8" },
  );

  return JSON.parse(stdout).diagnostics.map(({ filename }: { filename: string }) => filename);
}

function writeCases({ rule, kind, codes }: { rule: string; kind: string; codes: string[] }) {
  codes.forEach((code, index) => {
    writeFileSync(path.join(directory, rule, `${kind}-${index}.ts`), `${code}\n`);
  });
}
