import { SlidersHorizontal } from "lucide-react"

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { loadTeamLimitOverrides, type TeamLimitOverridesView } from "@/lib/admin/team-limit-overrides"
import { LimitOverridesForm } from "./limit-overrides-form"

// Staff limit overrides of one team. Its own Suspense boundary on the page. English only, like
// the rest of the admin area.
export async function TeamLimitOverridesCard({ teamId }: { teamId: string }) {
  const view = await loadTeamLimitOverrides({ teamId })

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <SlidersHorizontal className="h-5 w-5" />
          Plan limit overrides
        </CardTitle>
        <CardDescription>
          Custom limits for one team. An override replaces the plan limit, including add-ons. It
          stays through plan changes while the team pays. When the subscription ends, overrides
          at or above the Free limits are removed.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Lowering a limit deletes nothing. The team keeps its members but can&apos;t add more until
          it&apos;s under the limit.
        </p>
        <OverrideState view={view} />
        <LimitOverridesForm
          teamId={teamId}
          planLimits={view.planLimits}
          overrides={view.overrides}
          appliedOverrides={view.appliedOverrides}
          limits={view.limits}
          isSuspended={!view.isActive}
          hideFromCustomer={view.hideFromCustomer}
        />
      </CardContent>
    </Card>
  )
}

/** The state of the stored overrides now. `isActive` comes from getTeamEntitlements, as the limits do. */
function OverrideState({ view }: { view: TeamLimitOverridesView }) {
  const hasOverrides = Object.keys(view.overrides).length > 0

  if (!view.isActive) {
    return (
      <div className="space-y-2 rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="warning">Suspended</Badge>
          {view.hideFromCustomer ? <Badge variant="outline">Hidden from the customer</Badge> : null}
        </div>
        <p>
          A payment failed or the subscription isn&apos;t active, so the team gets the Free limits.
          Overrides below a Free limit still apply. The others apply again once a payment
          succeeds.
        </p>
      </div>
    )
  }
  if (!hasOverrides) {
    return null
  }

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <Badge variant="success">Applies now</Badge>
      {view.hideFromCustomer ? <Badge variant="outline">Hidden from the customer</Badge> : null}
    </div>
  )
}
