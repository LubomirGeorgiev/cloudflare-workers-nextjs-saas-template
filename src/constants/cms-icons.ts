/**
 * Iconify sets for navigation icons, with permissive licenses only. The picker groups results in
 * this order. Simple Icons are CC0, but the brands hold trademarks: remove `simple-icons` if a fork
 * does not want third-party logos.
 */
export const CMS_ICON_SET_PREFIXES = [
  "lucide",
  "tabler",
  "heroicons",
  "ph",
  "mdi",
  "material-symbols",
  "simple-icons",
] as const;

export type CmsIconSetPrefix = typeof CMS_ICON_SET_PREFIXES[number];

export const CMS_ICON_SET_LABELS: Record<CmsIconSetPrefix, string> = {
  "lucide": "Lucide",
  "tabler": "Tabler",
  "heroicons": "Heroicons",
  "ph": "Phosphor",
  "mdi": "Material Design Icons",
  "material-symbols": "Material Symbols",
  "simple-icons": "Simple Icons",
};

/**
 * The set for admin-uploaded SVGs. Not an Iconify prefix, so it is never looked up. It is not in
 * `CMS_ICON_SET_PREFIXES`, so a fork that trims that list keeps its uploads.
 */
export const CMS_CUSTOM_ICON_PREFIX = "custom";

/** Every prefix an icon key may carry: a licensed Iconify set, or our own uploads. */
export type CmsIconPrefix = CmsIconSetPrefix | typeof CMS_CUSTOM_ICON_PREFIX;

export function isIconifySetPrefix(prefix: string): prefix is CmsIconSetPrefix {
  return (CMS_ICON_SET_PREFIXES as readonly string[]).includes(prefix);
}

/**
 * The one gate on an icon key's prefix. The schema and `parseIconKey` both call it, so a hand-edited
 * save cannot reach a set the picker never offers, and a fork that trims the list trims both.
 */
export function isAllowedIconPrefix(prefix: string): prefix is CmsIconPrefix {
  return prefix === CMS_CUSTOM_ICON_PREFIX || isIconifySetPrefix(prefix);
}
