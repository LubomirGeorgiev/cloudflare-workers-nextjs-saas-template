"use client";

import { debounce } from "nuqs";

import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { AdminAlertMachine } from "@/lib/admin-alerts/admin-alerts";
import {
  ADMIN_ALERT_KINDS,
  ADMIN_ALERT_SOURCES,
  ADMIN_ALERT_SUBJECT_TYPES,
  type AdminAlertKind,
} from "@/lib/admin-alerts/alert-kinds";
import {
  ADMIN_ALERT_COMMENT_FILTERS,
  ADMIN_ALERT_LAST_SEEN_WINDOWS,
  ADMIN_ALERT_SEARCH_MAX_LENGTH,
} from "@/lib/admin-alerts/alert-list-filter";

import { useAlertListParams } from "./use-alert-list-params";

const SEARCH_DEBOUNCE_MS = 300;
// Base UI needs a string value for each item, so "no filter" has its own value.
const ALL = "all";

/** The selects and the search box. Each change reloads the list on the server. */
export function AlertSearchBar({ machines }: { machines: AdminAlertMachine[] }) {
  const { params, setParams, setFilter } = useAlertListParams();

  const machineGroups = MACHINE_GROUPS
    .map((group) => ({ ...group, machines: machines.filter((machine) => machine.subjectType === group.subjectType) }))
    .filter((group) => group.machines.length > 0);
  const selectedMachine = machines.find((machine) => machine.subjectId === params.subjectId);

  return (
    <div className="grid grid-cols-1 gap-2 min-[380px]:grid-cols-2 lg:flex lg:flex-wrap lg:items-center">
      <Input
        type="search"
        aria-label="Search alerts"
        placeholder="Search id, code, key, check, comment"
        maxLength={ADMIN_ALERT_SEARCH_MAX_LENGTH}
        value={params.q ?? ""}
        onChange={(event) => {
          const value = event.target.value;
          void setParams(
            { q: value === "" ? null : value, cursor: null },
            // A cleared box reloads at once. Typing waits for a pause.
            { limitUrlUpdates: value === "" ? undefined : debounce(SEARCH_DEBOUNCE_MS) },
          );
        }}
        className="h-9 min-[380px]:col-span-2 lg:w-72"
      />
      <FilterSelect
        label="Source"
        value={params.source ?? ALL}
        valueLabel={params.source ? SOURCE_LABELS[params.source] : "All sources"}
        onValueChange={(value) => setFilter({ source: value === ALL ? null : value as typeof params.source })}
      >
        <SelectItem value={ALL}>All sources</SelectItem>
        {Object.values(ADMIN_ALERT_SOURCES).map((source) => (
          <SelectItem key={source} value={source}>{SOURCE_LABELS[source]}</SelectItem>
        ))}
      </FilterSelect>
      <FilterSelect
        label="Kind"
        value={params.kind ?? ALL}
        valueLabel={params.kind ? ADMIN_ALERT_KINDS[params.kind].title : "All kinds"}
        onValueChange={(value) => setFilter({ kind: value === ALL ? null : value as AdminAlertKind })}
      >
        <SelectItem value={ALL}>All kinds</SelectItem>
        {Object.values(ADMIN_ALERT_SOURCES).map((source) => (
          <SelectGroup key={source}>
            <SelectLabel>{SOURCE_LABELS[source]}</SelectLabel>
            {KINDS.filter((kind) => ADMIN_ALERT_KINDS[kind].source === source).map((kind) => (
              <SelectItem key={kind} value={kind}>{ADMIN_ALERT_KINDS[kind].title}</SelectItem>
            ))}
          </SelectGroup>
        ))}
      </FilterSelect>
      <FilterSelect
        label="Machine"
        value={params.subjectId ?? ALL}
        valueLabel={params.subjectId
          ? (selectedMachine ? machineLabel(selectedMachine) : params.subjectId)
          : "All machines"}
        onValueChange={(value) => setFilter({ subjectId: value === ALL ? null : value })}
      >
        <SelectItem value={ALL}>All machines</SelectItem>
        {machineGroups.map((group) => (
          <SelectGroup key={group.subjectType}>
            <SelectLabel>{group.label}</SelectLabel>
            {group.machines.map((machine) => (
              <SelectItem key={machine.subjectId} value={machine.subjectId}>{machineLabel(machine)}</SelectItem>
            ))}
          </SelectGroup>
        ))}
      </FilterSelect>
      <FilterSelect
        label="Comments"
        value={params.comments ?? ADMIN_ALERT_COMMENT_FILTERS.ANY}
        valueLabel={COMMENT_LABELS[params.comments ?? ADMIN_ALERT_COMMENT_FILTERS.ANY]}
        onValueChange={(value) => setFilter({
          comments: value === ADMIN_ALERT_COMMENT_FILTERS.ANY ? null : value as typeof params.comments,
        })}
      >
        {Object.values(ADMIN_ALERT_COMMENT_FILTERS).map((filter) => (
          <SelectItem key={filter} value={filter}>{COMMENT_LABELS[filter]}</SelectItem>
        ))}
      </FilterSelect>
      <FilterSelect
        label="Last seen"
        value={params.lastSeen ?? ALL}
        valueLabel={params.lastSeen ? LAST_SEEN_LABELS[params.lastSeen] : "Any time"}
        onValueChange={(value) => setFilter({ lastSeen: value === ALL ? null : value as typeof params.lastSeen })}
      >
        <SelectItem value={ALL}>Any time</SelectItem>
        {Object.values(ADMIN_ALERT_LAST_SEEN_WINDOWS).map((window) => (
          <SelectItem key={window} value={window}>{LAST_SEEN_LABELS[window]}</SelectItem>
        ))}
      </FilterSelect>
    </div>
  );
}

function FilterSelect({
  label,
  value,
  valueLabel,
  onValueChange,
  children,
}: {
  label: string;
  value: string;
  valueLabel: string;
  onValueChange: (value: string) => void;
  children: React.ReactNode;
}) {
  return (
    <Select value={value} onValueChange={onValueChange}>
      <SelectTrigger aria-label={label} className="w-full min-w-0 lg:w-44">
        {/* Base UI reads the label off the mounted items, so a closed popup would show the raw value. */}
        <SelectValue>{() => valueLabel}</SelectValue>
      </SelectTrigger>
      <SelectContent>{children}</SelectContent>
    </Select>
  );
}

// A gone key or check has no name. Its id still finds its alerts.
function machineLabel(machine: AdminAlertMachine): string {
  return machine.name ?? `Deleted (${machine.subjectId})`;
}

const KINDS = Object.keys(ADMIN_ALERT_KINDS) as AdminAlertKind[];

const SOURCE_LABELS = {
  [ADMIN_ALERT_SOURCES.INTERNAL]: "Internal",
  [ADMIN_ALERT_SOURCES.EXTERNAL]: "External",
} as const;

const COMMENT_LABELS = {
  [ADMIN_ALERT_COMMENT_FILTERS.ANY]: "All comments",
  [ADMIN_ALERT_COMMENT_FILTERS.HAS]: "Has comments",
  [ADMIN_ALERT_COMMENT_FILTERS.MENTIONS_ME]: "Mentions me",
} as const;

const LAST_SEEN_LABELS = {
  [ADMIN_ALERT_LAST_SEEN_WINDOWS.DAY]: "Last 24 hours",
  [ADMIN_ALERT_LAST_SEEN_WINDOWS.WEEK]: "Last 7 days",
  [ADMIN_ALERT_LAST_SEEN_WINDOWS.MONTH]: "Last 30 days",
} as const;

const MACHINE_GROUPS = [
  { subjectType: ADMIN_ALERT_SUBJECT_TYPES.INGEST_KEY, label: "Ingest keys" },
  { subjectType: ADMIN_ALERT_SUBJECT_TYPES.HEARTBEAT_CHECK, label: "Heartbeat checks" },
] as const;
