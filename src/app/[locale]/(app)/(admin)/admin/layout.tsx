import type { Metadata } from "next"
import { Suspense } from "react"

import { AdminAlertsBadge, AdminHeartbeatsBadge } from "./_components/admin-nav-badges"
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
import { getLocale } from "@/i18n/server"
import { ADMIN_WEB_APP_SHORT_NAME, selectAdminWebManifestHref } from "@/lib/push/admin-web-app"

// Only the admin panel installs as a web app: iOS sends Web Push only to a Home Screen app.
export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()

  return {
    manifest: selectAdminWebManifestHref(locale),
    appleWebApp: { capable: true, title: ADMIN_WEB_APP_SHORT_NAME, statusBarStyle: "default" },
    // Older iOS versions read only the Apple name of the meta tag.
    other: { "apple-mobile-web-app-capable": "yes" },
  }
}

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
          heartbeatsBadge={
            <Suspense fallback={null}>
              <AdminHeartbeatsBadge />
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
