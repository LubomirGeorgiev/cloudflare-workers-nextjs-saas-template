import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const MIGRATIONS_DIR = fileURLToPath(new URL("./migrations", import.meta.url));
// Older migrations already ran in production, and some of them break these rules.
const FIRST_CHECKED_MIGRATION = "20260901";
const NEW_MIGRATION_FILE = /^(?:A|\?\?)\s+src\/db\/migrations\/([^/]+)\/migration\.sql$/;

const REBUILD_ADVICE =
  "This is a table rebuild: it can delete rows through ON DELETE cascades. Do not edit the SQL by hand. Find the drift between the schema and the snapshots, fix it, and run `pnpm db:generate` again.";

const FORBIDDEN_STATEMENTS = [
  { pattern: /__new_/i, reason: REBUILD_ADVICE },
  { pattern: /\bDROP\s+TABLE\b/i, reason: REBUILD_ADVICE },
  { pattern: /\bPRAGMA\s+(?:foreign_keys|legacy_alter_table|defer_foreign_keys)\b/i, reason: REBUILD_ADVICE },
  { pattern: /\bDROP\s+COLUMN\b/i, reason: "The old Worker still reads the column while the deploy runs. Ask a human first." },
  { pattern: /\bDEFAULT\b/i, reason: "A database default can only change with a table rebuild. Use `$defaultFn()`." },
  {
    pattern: /\bADD\s+(?:COLUMN\s+)?`\w+`[^;]*\b(?:NOT\s+NULL|UNIQUE|PRIMARY\s+KEY|STORED)\b/i,
    reason: "A new column on a populated table must be nullable and unconstrained.",
  },
  { pattern: /\b(?:VACUUM|REINDEX)\b/i, reason: "Keep a migration to schema changes only." },
] as const;

const checkedMigrations = readdirSync(MIGRATIONS_DIR)
  .filter((name) => name >= FIRST_CHECKED_MIGRATION && existsSync(`${MIGRATIONS_DIR}/${name}/migration.sql`))
  .map((name) => ({ name, sql: readFileSync(`${MIGRATIONS_DIR}/${name}/migration.sql`, "utf8") }));

describe("migration safety", () => {
  test("checks at least one migration", () => {
    expect(checkedMigrations.length).toBeGreaterThan(0);
  });

  test.each(checkedMigrations)("$name only adds to the schema", ({ sql }) => {
    expect(FORBIDDEN_STATEMENTS.filter(({ pattern }) => pattern.test(sql)).map(({ reason }) => reason)).toEqual([]);
  });
});

// A second migration in one commit means that the first one was wrong. Delete both and generate one.
// A human who wants more sets ALLOW_MULTIPLE_MIGRATIONS=1. A merge brings its own history.
describe.skipIf(process.env.ALLOW_MULTIPLE_MIGRATIONS === "1")("one new migration per commit", () => {
  test("in the working tree", ({ skip }) => {
    skip(git("rev-parse", "--verify", "--quiet", "MERGE_HEAD") !== null, "a merge is in progress");
    const status = git("status", "--porcelain", "--untracked-files=all", "--", "src/db/migrations");
    skip(status === null, "not a git checkout");

    expect(newMigrations(status ?? "").length).toBeLessThanOrEqual(1);
  });

  test("in the last commit", ({ skip }) => {
    skip(git("rev-parse", "--verify", "--quiet", "HEAD~1") === null, "no parent commit in this clone");
    skip(git("rev-parse", "--verify", "--quiet", "HEAD^2") !== null, "a merge commit");
    const diff = git("diff", "--name-status", "--diff-filter=A", "HEAD~1", "HEAD", "--", "src/db/migrations");

    expect(newMigrations(diff ?? "").length).toBeLessThanOrEqual(1);
  });
});

function newMigrations(nameStatus: string): string[] {
  return nameStatus.split("\n").flatMap((line) => NEW_MIGRATION_FILE.exec(line.trim())?.[1] ?? []);
}

function git(...args: string[]): string | null {
  try {
    return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}
