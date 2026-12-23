import { readFileSync } from "node:fs";

import { parseWranglerConfig } from "./utils/parse-wrangler.mjs";
import { findProductionConfigProblems } from "./utils/production-config.mjs";

const problems = findProductionConfigProblems({
  packageJson: JSON.parse(readFileSync("package.json", "utf8")),
  wrangler: parseWranglerConfig(),
  constantsSource: readFileSync("src/constants.ts", "utf8"),
  siteUrlOverride: process.env.NEXT_PUBLIC_SITE_URL,
});

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}

console.log("This check found no problem in the production configuration.");
