// Runs a local Worker server and fires the crons of wrangler.jsonc against it, because
// `wrangler dev` has no scheduler. `vite dev` gets the same timers from the `localCron` plugin.
//
//   node scripts/with-local-cron.mjs http://localhost:8787 -- wrangler dev --port 8787

import { spawn } from "node:child_process";

import { startLocalCron } from "../tools/local-cron.ts";

function main() {
  const [origin, separator, command, ...args] = process.argv.slice(2);

  if (!origin || separator !== "--" || !command) {
    console.error("Usage: node scripts/with-local-cron.mjs <origin> -- <command> [args...]");
    process.exit(1);
  }

  const child = spawn(command, args, { stdio: "inherit" });
  const stop = startLocalCron({ origin, log: (message) => console.log(message) });

  // Ctrl+C already reaches the child through the terminal's process group. A second SIGINT can
  // force-quit it, so this process only waits. Only SIGTERM is sent to this process alone.
  process.on("SIGINT", () => {});
  process.on("SIGTERM", () => child.kill("SIGTERM"));

  child.on("exit", (code) => {
    stop();
    process.exit(code ?? 1);
  });
}

main();
