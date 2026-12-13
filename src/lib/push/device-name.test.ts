import { describe, expect, test } from "vitest";

import { defaultPushDeviceName } from "@/lib/push/device-name";
import { PUSH_DEVICE_NAME_MAX_LENGTH } from "@/constants";

const USER_AGENTS = {
  chromeMac:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  edgeWindows:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
  safariIphone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
  safariIpadDesktopMode:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
  firefoxAndroid: "Mozilla/5.0 (Android 14; Mobile; rv:131.0) Gecko/131.0 Firefox/131.0",
  headlessChromeMac:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36",
} as const;

describe("defaultPushDeviceName", () => {
  test("names the browser and the platform", () => {
    expect(defaultPushDeviceName({ userAgent: USER_AGENTS.chromeMac })).toBe("Chrome on macOS");
    expect(defaultPushDeviceName({ userAgent: USER_AGENTS.safariIphone })).toBe("Safari on iPhone");
    expect(defaultPushDeviceName({ userAgent: USER_AGENTS.firefoxAndroid })).toBe("Firefox on Android");
  });

  test("names headless Chrome as Chrome, not as Safari", () => {
    expect(defaultPushDeviceName({ userAgent: USER_AGENTS.headlessChromeMac })).toBe("Chrome on macOS");
  });

  // Edge also says "Chrome" and "Safari", so the more specific name must win.
  test("prefers the specific browser over the engine it copies", () => {
    expect(defaultPushDeviceName({ userAgent: USER_AGENTS.edgeWindows })).toBe("Edge on Windows");
  });

  test("an iPad that sends a Mac user agent is an iPad when it has touch", () => {
    expect(defaultPushDeviceName({ userAgent: USER_AGENTS.safariIpadDesktopMode, maxTouchPoints: 5 })).toBe(
      "Safari on iPad",
    );
    expect(defaultPushDeviceName({ userAgent: USER_AGENTS.safariIpadDesktopMode, maxTouchPoints: 0 })).toBe(
      "Safari on macOS",
    );
  });

  test("always gives a name that the save schema accepts", () => {
    const unknown = defaultPushDeviceName({ userAgent: "" });
    const long = defaultPushDeviceName({ userAgent: "x".repeat(PUSH_DEVICE_NAME_MAX_LENGTH * 4) });

    for (const name of [unknown, long]) {
      expect(name.length).toBeGreaterThan(0);
      expect(name.length).toBeLessThanOrEqual(PUSH_DEVICE_NAME_MAX_LENGTH);
    }
  });
});
