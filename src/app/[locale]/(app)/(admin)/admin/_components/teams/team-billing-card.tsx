import { CreditCard } from "lucide-react"

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { getTeamBillingRisk } from "@/lib/admin/team-billing-admin"
import { CancelTeamSubscription } from "./cancel-team-subscription"

// No ownership transfer control here. A banned owner stays the owner, because a silent privilege
// grant is worse than a frozen team.
export async function TeamBillingCard({ teamId }: { teamId: string }) {
  const risk = await getTeamBillingRisk({ teamId })

  if (!risk.stripeSubscriptionId) {
    return null
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <CreditCard className="h-5 w-5" />
          Subscription
        </CardTitle>
        <CardDescription>
          Cancel this team&apos;s subscription now. Stripe bills anything already owed and issues
          no refund.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <CancelTeamSubscription
          teamId={teamId}
          subscriptionStatus={risk.subscriptionStatus}
          memberCount={risk.memberCount}
          openInvoices={risk.openInvoices}
        />
      </CardContent>
    </Card>
  )
}
