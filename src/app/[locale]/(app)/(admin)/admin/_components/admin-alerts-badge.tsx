import "server-only"

import { SidebarMenuBadge } from "@/components/ui/sidebar"
import { countUnreadAdminAlerts } from "@/lib/admin-alerts/admin-alerts"
import { ADMIN_ALERT_SEVERITIES } from "@/lib/admin-alerts/alert-kinds"
import { formatUnreadBadgeCount } from "@/lib/admin-alerts/alert-rules"
import { cn } from "@/lib/utils"

export async function AdminAlertsBadge() {
  const unread = await loadUnreadCount()

  if (!unread || unread.total === 0) {
    return null
  }

  const errorCount = unread.bySeverity[ADMIN_ALERT_SEVERITIES.ERROR]
  const hasErrors = errorCount > 0

  return (
    <SidebarMenuBadge
      className={cn(
        hasErrors
          ? "bg-destructive text-destructive-foreground peer-hover/menu-button:text-destructive-foreground peer-data-[active=true]/menu-button:text-destructive-foreground"
          : "bg-sidebar-accent",
      )}
    >
      {formatUnreadBadgeCount(unread.total)}
      <span className="sr-only">
        {hasErrors ? ` unread alerts, ${errorCount} errors` : " unread alerts"}
      </span>
    </SidebarMenuBadge>
  )
}

// The badge sits in the admin layout: a failed count must hide the badge, not break every admin page.
async function loadUnreadCount(): Promise<Awaited<ReturnType<typeof countUnreadAdminAlerts>> | null> {
  try {
    return await countUnreadAdminAlerts()
  } catch (error) {
    console.error(JSON.stringify({
      event: "admin_alerts_badge_failed",
      provider: "d1",
      operation: "count_unread_admin_alerts",
      errorName: error instanceof Error ? error.name : "unknown",
    }))
    return null
  }
}
