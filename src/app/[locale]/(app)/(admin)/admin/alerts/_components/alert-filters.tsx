import { buttonVariants } from "@/components/ui/button";
import { ADMIN_ALERTS_PATH } from "@/constants";
import { Link } from "@/i18n/navigation";
import { ADMIN_ALERT_SEVERITIES, type AdminAlertSeverity } from "@/lib/admin-alerts/alert-kinds";
import { ADMIN_ALERT_LIST_STATES, type AdminAlertListState } from "@/lib/admin-alerts/alert-rules";

import { serializeAdminAlertSearchParams } from "./alert-search-params";

// Plain links, so a filter change renders on the server. A filter change drops the cursor.
export function AlertFilters({
  severity,
  state,
}: {
  severity: AdminAlertSeverity | null;
  state: AdminAlertListState;
}) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
      <FilterGroup
        label="Filter by state"
        options={STATE_OPTIONS.map((option) => ({
          label: option.label,
          isActive: option.value === state,
          href: serializeAdminAlertSearchParams(ADMIN_ALERTS_PATH, { severity, state: option.value }),
        }))}
      />
      <FilterGroup
        label="Filter by severity"
        options={SEVERITY_OPTIONS.map((option) => ({
          label: option.label,
          isActive: option.value === severity,
          href: serializeAdminAlertSearchParams(ADMIN_ALERTS_PATH, { severity: option.value, state }),
        }))}
      />
    </div>
  );
}

function FilterGroup({ label, options }: { label: string; options: FilterOption[] }) {
  return (
    <nav aria-label={label} className="inline-flex w-fit gap-1 rounded-md border p-1">
      {options.map((option) => (
        <Link
          key={option.label}
          href={option.href}
          prefetch={false}
          aria-current={option.isActive ? "page" : undefined}
          className={buttonVariants({ variant: option.isActive ? "secondary" : "ghost", size: "sm" })}
        >
          {option.label}
        </Link>
      ))}
    </nav>
  );
}

const STATE_OPTIONS: { value: AdminAlertListState; label: string }[] = [
  { value: ADMIN_ALERT_LIST_STATES.UNREAD, label: "Unread" },
  { value: ADMIN_ALERT_LIST_STATES.READ, label: "Read" },
  { value: ADMIN_ALERT_LIST_STATES.ALL, label: "All" },
];

const SEVERITY_OPTIONS: { value: AdminAlertSeverity | null; label: string }[] = [
  { value: null, label: "All severities" },
  { value: ADMIN_ALERT_SEVERITIES.ERROR, label: "Errors" },
  { value: ADMIN_ALERT_SEVERITIES.WARNING, label: "Warnings" },
];

interface FilterOption {
  label: string;
  isActive: boolean;
  href: string;
}
