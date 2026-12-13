import { Cron, type CronOptions } from "croner";
import type { Plugin } from "vite";

import { getCronTriggers } from "./wrangler-config.ts";

// Neither `vite dev` nor `wrangler dev` runs Cron Triggers on a schedule. This fires each cron of
// wrangler.jsonc at its real time through the Miniflare trigger, so local work sees the same sweeps.

const SCHEDULED_TRIGGER_PATH = "/cdn-cgi/local/scheduled";
const LOG_PREFIX = "[local-cron]";

// Cloudflare runs crons in UTC and counts weekdays from 1 = Sunday, as Quartz does.
export const CLOUDFLARE_CRON_OPTIONS = {
  timezone: "UTC",
  alternativeWeekdays: true,
} as const satisfies CronOptions;

/** Starts one timer for each cron in wrangler.jsonc. The result stops them. */
export function startLocalCron({ origin, log }: { origin: string; log: (message: string) => void }): () => void {
  const crons = getCronTriggers();
  const jobs = crons.map((cron) =>
    // `protect` skips a run while the previous run of the same cron still waits for its answer.
    new Cron(cron, { ...CLOUDFLARE_CRON_OPTIONS, protect: true }, () => fireCron({ origin, cron, log })),
  );

  if (crons.length > 0) {
    log(`${LOG_PREFIX} runs ${crons.map((cron) => `"${cron}"`).join(", ")} against ${origin}`);
  }

  return () => {
    for (const job of jobs) {
      job.stop();
    }
  };
}

/** The `vite dev` half. `pnpm preview` runs `wrangler dev`, so it uses `scripts/with-local-cron.mjs`. */
export function localCron(): Plugin {
  return {
    name: "local-cron",
    apply: "serve",
    configureServer(server) {
      const httpServer = server.httpServer;

      // A middleware-mode server never listens, so it never fires crons.
      httpServer?.once("listening", () => {
        const address = httpServer.address();

        if (!address || typeof address === "string") {
          return;
        }

        const stop = startLocalCron({
          origin: `http://localhost:${address.port}`,
          log: (message) => server.config.logger.info(message, { timestamp: true }),
        });

        httpServer.once("close", stop);
      });
    },
  };
}

async function fireCron({ origin, cron, log }: { origin: string; cron: string; log: (message: string) => void }) {
  const url = new URL(SCHEDULED_TRIGGER_PATH, origin);
  url.searchParams.set("cron", cron);

  try {
    const response = await fetch(url);
    log(`${LOG_PREFIX} ran "${cron}": HTTP ${response.status}`);
  } catch (error) {
    log(`${LOG_PREFIX} could not run "${cron}": ${error instanceof Error ? error.message : String(error)}`);
  }
}
