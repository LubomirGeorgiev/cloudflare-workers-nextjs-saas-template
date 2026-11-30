/**
 * Shared shape of every generated OpenGraph card. Keep this file import-free: Vinext imports every
 * `opengraph-image.tsx` statically, so each cold isolate evaluates them. The renderer stays behind
 * `await import()`. See docs/worker-hot-path-and-bundle-size.md.
 */

// 1200x630 is the ratio Facebook/X/LinkedIn/Slack all crop to without letterboxing.
export const OG_IMAGE_SIZE = { width: 1200, height: 630 } as const

export const OG_IMAGE_CONTENT_TYPE = "image/png"

// Rasterizing through satori + resvg costs real Worker CPU, so let the CDN absorb repeat hits.
// Not immutable: a CMS title edit has to be able to reach the card.
export const OG_IMAGE_CACHE_CONTROL =
  "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800"

// Longest strings that still fit the card's type ramp; past this the renderer truncates.
export const OG_TITLE_MAX_LENGTH = 110
export const OG_DESCRIPTION_MAX_LENGTH = 150
export const OG_EYEBROW_MAX_LENGTH = 28
export const OG_META_MAX_LENGTH = 60
