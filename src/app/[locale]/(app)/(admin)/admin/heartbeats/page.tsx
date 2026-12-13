import { HeartPulse } from "lucide-react"
import type { Metadata } from "next"

import { PageHeader } from "@/components/page-header"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { ADMIN_API_DOCS_PATH, ADMIN_HEARTBEATS_PATH, SITE_URL } from "@/constants"
import { Link } from "@/i18n/navigation"
import { ADMIN_ALERTS_INGEST_SCOPE } from "@/lib/api/admin-scopes"
import { listHeartbeatChecks, listIngestKeyOptions } from "@/lib/heartbeats/heartbeat-checks"
import {
  HEARTBEAT_STATES,
  selectHeartbeatDeadline,
  selectHeartbeatState,
} from "@/lib/heartbeats/heartbeat-rules"
import { requireAdminOrRedirectHome } from "@/utils/auth-redirect"

import { HeartbeatCheckDialog } from "./_components/heartbeat-check-dialog"
import {
  HEARTBEAT_AUTH_HEADER_FILE,
  buildHeartbeatFailCommand,
  buildHeartbeatPingCommand,
} from "./_components/heartbeat-display"
import { HeartbeatsTable, type HeartbeatTableRow } from "./_components/heartbeats-table"

export const metadata: Metadata = {
  title: "Heartbeats | Admin",
  description: "Scheduled jobs that must ping in time",
}

const EXAMPLE_NAME = "<name>"

export default async function AdminHeartbeatsPage() {
  await requireAdminOrRedirectHome()

  const [checks, keys] = await Promise.all([listHeartbeatChecks(), listIngestKeyOptions()])
  const now = new Date()
  const keyOptions = keys.map((key) => ({ id: key.id, label: `${key.name} (${key.keyHint})` }))
  const rows: HeartbeatTableRow[] = checks.map((check) => {
    const state = selectHeartbeatState({ check, now })

    return {
      id: check.id,
      name: check.name,
      state,
      intervalSeconds: check.intervalSeconds,
      graceSeconds: check.graceSeconds,
      lastPingAt: check.lastPingAt,
      lastStatus: check.lastStatus,
      lastExitCode: check.lastExitCode,
      deadline: state === HEARTBEAT_STATES.PAUSED ? null : selectHeartbeatDeadline(check),
      apiKeyId: check.apiKeyId,
      keyName: check.keyName,
      isKeyLive: check.isKeyLive,
      pingCommand: buildHeartbeatPingCommand({ origin: SITE_URL, name: check.name }),
    }
  })

  return (
    <>
      <PageHeader
        items={[
          { href: "/admin", label: "Admin" },
          { href: ADMIN_HEARTBEATS_PATH, label: "Heartbeats" },
        ]}
      />
      <main className="flex w-full min-w-0 flex-col gap-6 p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex flex-col gap-1">
            <h1 className="text-3xl font-bold">Heartbeats</h1>
            <p className="text-sm text-muted-foreground">
              Scheduled jobs that ping after each run. A late job records a &quot;Heartbeat
              missed&quot; alert, and a failed run records &quot;Heartbeat failed&quot;.
            </p>
          </div>
          <HeartbeatCheckDialog
            trigger={<Button />}
            triggerLabel="New check"
            keyOptions={keyOptions}
            ingestScope={ADMIN_ALERTS_INGEST_SCOPE}
          />
        </div>

        {rows.length > 0 ? <HeartbeatsTable rows={rows} keyOptions={keyOptions} ingestScope={ADMIN_ALERTS_INGEST_SCOPE} /> : <EmptyState />}

        <Card>
          <CardHeader>
            <CardTitle>How a job pings</CardTitle>
            <CardDescription>
              Each check accepts pings only from its key. The key must have{" "}
              <code className="font-mono text-xs">{ADMIN_ALERTS_INGEST_SCOPE}</code> as its only scope.
              Create one on the <Link href={ADMIN_API_DOCS_PATH} className="underline underline-offset-4">Internal API</Link> page.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <p className="text-muted-foreground">
              Put the key in a file that only the job can read, as one header line:
            </p>
            <pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs">
              {`# ${HEARTBEAT_AUTH_HEADER_FILE}\nAuthorization: Bearer <key>`}
            </pre>
            <p className="text-muted-foreground">After a successful run, the job sends:</p>
            <pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs">
              {buildHeartbeatPingCommand({ origin: SITE_URL, name: EXAMPLE_NAME })}
            </pre>
            <p className="text-muted-foreground">After a failed run, it can send the exit code:</p>
            <pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs">
              {buildHeartbeatFailCommand({ origin: SITE_URL, name: EXAMPLE_NAME })}
            </pre>
            <p className="text-muted-foreground">
              Never put the key in the URL: the server refuses such a request with 400.
            </p>
          </CardContent>
        </Card>
      </main>
    </>
  )
}

function EmptyState() {
  return (
    <div className="flex flex-col items-center gap-2 rounded-md border border-dashed px-6 py-12 text-center">
      <HeartPulse className="size-8 text-muted-foreground" aria-hidden />
      <p className="font-medium">No heartbeat checks</p>
      <p className="text-sm text-muted-foreground">
        Create a check for each scheduled job that must run in time.
      </p>
    </div>
  )
}
