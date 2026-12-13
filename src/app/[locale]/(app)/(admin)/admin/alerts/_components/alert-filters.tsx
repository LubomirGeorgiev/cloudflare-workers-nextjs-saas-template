"use client";

import { Button } from "@/components/ui/button";
import { ADMIN_ALERT_SEVERITIES, type AdminAlertSeverity } from "@/lib/admin-alerts/alert-kinds";
import { ADMIN_ALERT_LIST_STATES, type AdminAlertListState } from "@/lib/admin-alerts/alert-rules";

import { useAlertListParams } from "./use-alert-list-params";

// In the nuqs state of the search box, so a click keeps search text that is still in the debounce.
export function AlertFilters() {
  const { params, setFilter } = useAlertListParams();

  return (
    <div className="flex flex-wrap items-center gap-2 sm:gap-4">
      <FilterGroup
        label="Filter by state"
        options={STATE_OPTIONS.map((option) => ({
          label: option.label,
          isActive: option.value === params.state,
          onSelect: () => setFilter({ state: option.value }),
        }))}
      />
      <FilterGroup
        label="Filter by severity"
        options={SEVERITY_OPTIONS.map((option) => ({
          label: option.label,
          isActive: option.value === params.severity,
          onSelect: () => setFilter({ severity: option.value }),
        }))}
      />
    </div>
  );
}

function FilterGroup({ label, options }: { label: string; options: FilterOption[] }) {
  return (
    <div role="group" aria-label={label} className="inline-flex w-fit max-w-full flex-wrap gap-1 rounded-md border p-1">
      {options.map((option) => (
        <Button
          key={option.label}
          type="button"
          variant={option.isActive ? "secondary" : "ghost"}
          size="sm"
          aria-pressed={option.isActive}
          onClick={option.onSelect}
        >
          {option.label}
        </Button>
      ))}
    </div>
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
  onSelect: () => void;
}
