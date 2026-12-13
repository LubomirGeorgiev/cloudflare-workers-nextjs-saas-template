import { Badge, type BadgeProps } from "@/components/ui/badge"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { HEARTBEAT_PING_STATUSES, HEARTBEAT_STATES, type HeartbeatState } from "@/lib/heartbeats/heartbeat-rules"

import { RelativeDateCell } from "../../_components/relative-date-cell"
import type { HeartbeatKeyOption } from "./heartbeat-check-dialog"
import { formatDurationSeconds } from "./heartbeat-display"
import { HeartbeatRowActions } from "./heartbeat-row-actions"

export function HeartbeatsTable({
  rows,
  keyOptions,
  ingestScope,
}: {
  rows: HeartbeatTableRow[]
  keyOptions: HeartbeatKeyOption[]
  ingestScope: string
}) {
  return (
    <div className="overflow-x-auto rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            {COLUMN_LABELS.map((label) => (
              <TableHead key={label}>{label}</TableHead>
            ))}
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <HeartbeatRow key={row.id} row={row} keyOptions={keyOptions} ingestScope={ingestScope} />
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

function HeartbeatRow({
  row,
  keyOptions,
  ingestScope,
}: {
  row: HeartbeatTableRow
  keyOptions: HeartbeatKeyOption[]
  ingestScope: string
}) {
  const keyLabel = row.keyName ?? "Deleted key"

  return (
    <TableRow>
      <TableCell className="min-w-64 align-top">
        <div className="font-mono text-sm font-medium">{row.name}</div>
        {/* One line that scrolls, so the command never breaks inside a word or a URL. */}
        <code className="mt-1 block max-w-xs overflow-x-auto whitespace-nowrap pb-1 font-mono text-xs text-muted-foreground">
          {row.pingCommand}
        </code>
      </TableCell>
      <TableCell className="whitespace-nowrap align-top">
        <StateBadge state={row.state} />
      </TableCell>
      <TableCell className="whitespace-nowrap align-top text-sm">
        <div>Every {formatDurationSeconds(row.intervalSeconds)}</div>
        <div className="text-xs text-muted-foreground">Grace {formatDurationSeconds(row.graceSeconds)}</div>
      </TableCell>
      <TableCell className="whitespace-nowrap align-top text-sm">
        <RelativeDateCell value={row.lastPingAt} emptyLabel="Never" />
        {row.lastStatus ? (
          <div className="text-xs text-muted-foreground">
            {row.lastStatus === HEARTBEAT_PING_STATUSES.FAIL ? "Failed" : "OK"}
            {row.lastExitCode === null ? null : `, exit code ${row.lastExitCode}`}
          </div>
        ) : null}
      </TableCell>
      <TableCell className="whitespace-nowrap align-top text-sm">
        {row.deadline ? <RelativeDateCell value={row.deadline} /> : <span className="text-muted-foreground">Paused</span>}
      </TableCell>
      <TableCell className="align-top text-sm">
        <div>{keyLabel}</div>
        {row.isKeyLive ? null : (
          <div className="text-xs text-destructive">This key cannot ping. Pick another key.</div>
        )}
      </TableCell>
      <TableCell className="w-px whitespace-nowrap align-top">
        <HeartbeatRowActions
          keyOptions={keyOptions}
          ingestScope={ingestScope}
          check={{
            checkId: row.id,
            name: row.name,
            intervalSeconds: row.intervalSeconds,
            graceSeconds: row.graceSeconds,
            apiKeyId: row.apiKeyId,
            keyLabel,
            isPaused: row.state === HEARTBEAT_STATES.PAUSED,
          }}
        />
      </TableCell>
    </TableRow>
  )
}

function StateBadge({ state }: { state: HeartbeatState }) {
  const { label, variant } = STATE_BADGES[state]

  return <Badge variant={variant}>{label}</Badge>
}

const COLUMN_LABELS = ["Check", "State", "Schedule", "Last ping", "Next deadline", "Key"] as const

const STATE_BADGES = {
  [HEARTBEAT_STATES.NEVER]: { label: "Waiting for first ping", variant: "outline" },
  [HEARTBEAT_STATES.UP]: { label: "Up", variant: "success" },
  [HEARTBEAT_STATES.LATE]: { label: "Late", variant: "warning" },
  [HEARTBEAT_STATES.MISSED]: { label: "Missed", variant: "destructive" },
  [HEARTBEAT_STATES.FAILED]: { label: "Failed", variant: "destructive" },
  [HEARTBEAT_STATES.PAUSED]: { label: "Paused", variant: "secondary" },
} as const satisfies Record<HeartbeatState, { label: string; variant: BadgeProps["variant"] }>

export interface HeartbeatTableRow {
  id: string
  name: string
  state: HeartbeatState
  intervalSeconds: number
  graceSeconds: number
  lastPingAt: Date | null
  lastStatus: string | null
  lastExitCode: number | null
  /** Null for a paused check: it has no clock. */
  deadline: Date | null
  apiKeyId: string
  keyName: string | null
  isKeyLive: boolean
  pingCommand: string
}
