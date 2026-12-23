// Style rules that old code still breaks. `tools/lint-ratchet-baseline.json` holds the count per file
// and rule. Any other count fails: a higher one is new, and a lower one must lower the baseline.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { countByFileAndRule, findRegressions, findStaleEntries } from "./utils/lint-ratchet.mjs";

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
const regressions = findRegressions({ findings, counts, baseline });
const staleEntries = findStaleEntries({ counts, baseline });

for (const { file, line, rule, message } of regressions) {
  console.error(`${file}:${line} ${rule}: ${message}`);
}

if (regressions.length > 0) {
  console.error("\nFix the new finding in each file above. The list also shows the old findings of that file.");
  console.error("Only for a file rename or an upstream merge, run `node scripts/lint-ratchet.mjs --update`.");
  process.exit(1);
}

if (staleEntries.length > 0) {
  for (const { file, rule, permitted, count } of staleEntries) {
    console.error(`${file} ${rule}: the baseline permits ${permitted}, and the code has ${count}`);
  }

  console.error("\nRun `node scripts/lint-ratchet.mjs --update` to lower the baseline, so the old findings cannot come back.");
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
