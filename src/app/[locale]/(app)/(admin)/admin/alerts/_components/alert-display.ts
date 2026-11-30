import type { AdminAlertDetails } from "@/lib/admin-alerts/alert-kinds";

// The table row has room for one short line. The rest shows as "+N more".
const DETAILS_LINE_MAX_ENTRIES = 4;
const DETAILS_SEPARATOR = " · ";

/** One short line from the numbers and codes in `details`, or null when there are none. */
export function formatAlertDetails(details: AdminAlertDetails | null): string | null {
  const entries = Object.entries(details ?? {});

  if (entries.length === 0) {
    return null;
  }

  const shown = entries
    .slice(0, DETAILS_LINE_MAX_ENTRIES)
    .map(([key, value]) => `${key}: ${value}`);
  const hiddenCount = entries.length - shown.length;

  if (hiddenCount > 0) {
    shown.push(`+${hiddenCount} more`);
  }

  return shown.join(DETAILS_SEPARATOR);
}
