/**
 * Escapes text interpolated into a hand-built HTML string. Shared so the email templates and the
 * `pnpm email:preview` contact sheet escape the same characters.
 */
export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
