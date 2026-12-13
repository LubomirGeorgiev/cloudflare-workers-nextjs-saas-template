import "server-only"

import { HeartPulse } from "lucide-react"

import { countUnreadAdminAlerts } from "@/lib/admin-alerts/admin-alerts"
import { ADMIN_ALERT_SEVERITIES } from "@/lib/admin-alerts/alert-kinds"
import { formatUnreadBadgeCount } from "@/lib/admin-alerts/alert-rules"
import { countDownHeartbeatChecks } from "@/lib/heartbeats/heartbeat-checks"
import { cn } from "@/lib/utils"

const BADGE_CLASS =
  "flex h-5 min-w-5 shrink-0 items-center justify-center gap-0.5 rounded-md px-1 text-xs font-medium tabular-nums"

export async function AdminAlertsBadge() {
  const unread = await loadOrHide({ operation: "count_unread_admin_alerts", load: countUnreadAdminAlerts })

  if (!unread || unread.total === 0) {
    return null
  }

  const errorCount = unread.bySeverity[ADMIN_ALERT_SEVERITIES.ERROR]
  const hasErrors = errorCount > 0

  return (
    <span
      className={cn(
        BADGE_CLASS,
        hasErrors ? "bg-destructive text-white" : "bg-sidebar-accent text-sidebar-accent-foreground",
      )}
    >
      {formatUnreadBadgeCount(unread.total)}
      <span className="sr-only">
        {hasErrors ? ` unread alerts, ${errorCount} errors` : " unread alerts"}
      </span>
    </span>
  )
}

export async function AdminHeartbeatsBadge() {
  const down = await loadOrHide({ operation: "count_down_heartbeat_checks", load: countDownHeartbeatChecks })

  if (!down) {
    return null
  }

  return (
    <span className={cn(BADGE_CLASS, "bg-amber-500/15 text-amber-700 dark:text-amber-400")}>
      <HeartPulse aria-hidden className="size-3" />
      {formatUnreadBadgeCount(down)}
      <span className="sr-only"> heartbeat checks missed or failed</span>
    </span>
  )
}

// The badges sit in the admin layout: a failed count must hide the badge, not break every admin page.
async function loadOrHide<Result>({
  operation,
  load,
}: {
  operation: string
  load: () => Promise<Result>
}): Promise<Result | null> {
  try {
    return await load()
  } catch (error) {
    console.error(JSON.stringify({
      event: "admin_nav_badge_failed",
      provider: "d1",
      operation,
      errorName: error instanceof Error ? error.name : "unknown",
    }))
    return null
  }
}
