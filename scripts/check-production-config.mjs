import { readFileSync } from "node:fs";

import { resolveDeployedSiteUrl } from "./utils/deploy-site-url.mjs";
import { parseWranglerConfig } from "./utils/parse-wrangler.mjs";
import { findProductionConfigProblems } from "./utils/production-config.mjs";

const problems = findProductionConfigProblems({
  packageJson: JSON.parse(readFileSync("package.json", "utf8")),
  wrangler: parseWranglerConfig(),
  constantsSource: readFileSync("src/constants.ts", "utf8"),
  siteUrl: resolveDeployedSiteUrl(),
});

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}

console.log("The production configuration has no template values left.");
