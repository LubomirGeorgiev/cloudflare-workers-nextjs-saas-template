// Style rules that old code still breaks. `tools/lint-ratchet-baseline.json` holds the count per file
// and rule. A higher count fails, so new code follows the rule and old code needs no rewrite.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CONFIG_PATH = ".oxlintrc.ratchet.json";
const BASELINE_PATH = fileURLToPath(new URL("../tools/lint-ratchet-baseline.json", import.meta.url));
const LINTED_PATHS = ["src", "worker-entrypoint.ts"];
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

const findings = runOxlint();
const counts = countByFileAndRule(findings);

if (process.argv.includes("--update")) {
  writeFileSync(BASELINE_PATH, `${JSON.stringify(counts, null, 2)}\n`);
  console.log(`Wrote ${BASELINE_PATH}`);
  process.exit(0);
}

const baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf8"));
const regressions = findings.filter(
  ({ file, rule }) => counts[file][rule] > (baseline[file]?.[rule] ?? 0),
);

for (const { file, line, rule, message } of regressions) {
  console.error(`${file}:${line} ${rule}: ${message}`);
}

if (regressions.length > 0) {
  console.error("\nFix the new finding in each file above. The list also shows the old findings of that file.");
  console.error("Only for a file rename or an upstream merge, run `node scripts/lint-ratchet.mjs --update`.");
  process.exit(1);
}

function runOxlint() {
  const { stdout, stderr } = spawnSync(
    process.execPath,
    ["node_modules/oxlint/bin/oxlint", "-c", CONFIG_PATH, "-f", "json", ...LINTED_PATHS],
    { cwd: ROOT, encoding: "utf8", maxBuffer: MAX_OUTPUT_BYTES },
  );

  // A config error prints no JSON, and a silent pass would turn every rule here off.
  if (!stdout.startsWith("{")) {
    console.error(stdout || stderr);
    process.exit(1);
  }

  return JSON.parse(stdout)
    .diagnostics.map(({ filename, code, message, labels }) => ({
      file: filename,
      line: labels[0]?.span.line ?? 0,
      rule: code,
      message,
    }))
    .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

function countByFileAndRule(items) {
  const result = {};

  for (const { file, rule } of items) {
    result[file] ??= {};
    result[file][rule] = (result[file][rule] ?? 0) + 1;
  }

  return result;
}
