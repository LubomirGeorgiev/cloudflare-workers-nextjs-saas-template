import { PUSH_DEVICE_NAME_MAX_LENGTH } from "@/constants";

// First match wins, so the more specific names come first (Edge and Opera also say "Chrome",
// and an iPad on iPadOS 13+ says "Macintosh").
const BROWSER_PATTERNS = [
  { name: "Edge", pattern: /\bEdg(?:e|A|iOS)?\//u },
  { name: "Opera", pattern: /\b(?:OPR|Opera)\//u },
  { name: "Samsung Internet", pattern: /\bSamsungBrowser\//u },
  { name: "Firefox", pattern: /\b(?:Firefox|FxiOS)\//u },
  // Headless Chrome says "HeadlessChrome/", with no word break before "Chrome".
  { name: "Chrome", pattern: /(?:Chrome|CriOS)\//u },
  { name: "Safari", pattern: /\bSafari\//u },
] as const;

const PLATFORM_PATTERNS = [
  { name: "iPhone", pattern: /\biPhone\b/u },
  { name: "iPad", pattern: /\biPad\b/u },
  { name: "Android", pattern: /\bAndroid\b/u },
  { name: "Windows", pattern: /\bWindows\b/u },
  { name: "ChromeOS", pattern: /\bCrOS\b/u },
  { name: "macOS", pattern: /\bMacintosh\b/u },
  { name: "Linux", pattern: /\bLinux\b/u },
] as const;

const FALLBACK_DEVICE_NAME = "This browser";

/** A first name for a new device, such as "Chrome on macOS". The admin can change it. */
export function defaultPushDeviceName({
  userAgent,
  maxTouchPoints = 0,
}: {
  userAgent: string;
  /** `navigator.maxTouchPoints`. iPadOS sends a Mac user agent, and only touch tells them apart. */
  maxTouchPoints?: number;
}): string {
  const browser = BROWSER_PATTERNS.find(({ pattern }) => pattern.test(userAgent))?.name;
  let platform: string | undefined = PLATFORM_PATTERNS.find(({ pattern }) => pattern.test(userAgent))?.name;

  if (platform === "macOS" && maxTouchPoints > 1) {
    platform = "iPad";
  }

  const name = [browser, platform].filter(Boolean).join(" on ");

  return (name || FALLBACK_DEVICE_NAME).slice(0, PUSH_DEVICE_NAME_MAX_LENGTH);
}
