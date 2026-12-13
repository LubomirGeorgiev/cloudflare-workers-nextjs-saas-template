import { Cron } from "croner";
import { describe, expect, test } from "vitest";

import { CLOUDFLARE_CRON_OPTIONS } from "./local-cron.ts";
import { getCronTriggers } from "./wrangler-config.ts";

function nextRun({ cron, from }: { cron: string; from: string }): string | undefined {
  return new Cron(cron, { ...CLOUDFLARE_CRON_OPTIONS, paused: true }).nextRun(new Date(from))?.toISOString();
}

describe("local cron", () => {
  test("parses every cron in wrangler.jsonc", () => {
    for (const cron of getCronTriggers()) {
      expect(nextRun({ cron, from: "2026-12-13T12:00:00.000Z" })).toBeDefined();
    }
  });

  test("counts weekdays from 1 = Sunday and runs in UTC, as Cloudflare does", () => {
    // 2026-12-13 is a Sunday.
    expect(nextRun({ cron: "0 0 * * 1", from: "2026-12-12T12:00:00.000Z" })).toBe("2026-12-13T00:00:00.000Z");
    expect(nextRun({ cron: "0 0 * * 2", from: "2026-12-13T12:00:00.000Z" })).toBe("2026-12-14T00:00:00.000Z");
    expect(nextRun({ cron: "30 9 * * SUN", from: "2026-12-13T00:00:00.000Z" })).toBe("2026-12-13T09:30:00.000Z");
  });
});
