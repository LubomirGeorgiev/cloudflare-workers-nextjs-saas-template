import { Suspense } from "react"

import { AdminAlertsBadge } from "./_components/admin-alerts-badge"
import { AdminSidebar } from "./_components/admin-sidebar"
import { SessionHydrator } from "@/components/session-hydrator"
import { requireAdminOrRedirectHome } from "@/utils/auth-redirect"
import { isBillingEnabled } from "@/flags"
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar"
import { Separator } from "@/components/ui/separator"

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const session = await requireAdminOrRedirectHome()

  return (
    <SessionHydrator session={session}>
      <SidebarProvider>
        <AdminSidebar
          serverSession={session}
          billingEnabled={isBillingEnabled()}
          alertsBadge={
            <Suspense fallback={null}>
              <AdminAlertsBadge />
            </Suspense>
          }
        />
        <SidebarInset className="w-full flex flex-col">
          <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4 md:hidden">
            <SidebarTrigger className="-ml-1" />
            <Separator orientation="vertical" className="h-4" />
            <span className="text-sm font-medium">Admin</span>
          </header>
          {children}
        </SidebarInset>
      </SidebarProvider>
    </SessionHydrator>
  )
}
