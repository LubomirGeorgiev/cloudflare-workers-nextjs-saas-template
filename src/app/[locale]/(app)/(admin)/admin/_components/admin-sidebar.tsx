"use client"

import { type ReactNode } from "react"
import type { Route } from 'next'
import { Bell, BellRing, Bug, Building2, CalendarClock, FileText, HeartPulse, Image, PanelLeft, Plug, Shield, ShieldOff, Tags, Terminal, Users, Zap } from "lucide-react"

import { NavMain } from "@/components/nav-main"
import { ADMIN_ALERTS_PATH, ADMIN_HEARTBEATS_PATH, ADMIN_NOTIFICATIONS_PATH } from "@/constants"
import { NavUser } from "@/components/nav-user"
import { getSidebarBillingUrl, type NavItem, type NavMainItem } from "@/components/app-sidebar-data"
import { useSessionStore } from "@/state/session"
import type { SessionValidationResult } from "@/types"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarGroup,
} from "@/components/ui/sidebar"
import { cmsConfig } from "@/../cms.config"
import { getCmsNavigations } from "@/lib/cms/cms-navigation-config"

// Dynamically generate CMS collection nav items
const cmsCollectionItems: NavItem[] = Object.entries(cmsConfig.collections).map(
  ([slug, collection]) => ({
    title: collection.labels.plural,
    url: `/admin/cms/${slug}` as Route,
    icon: FileText,
  })
);

const cmsNavigationItems: NavItem[] = getCmsNavigations().map((navigation) => ({
  title: navigation.label,
  url: `/admin/cms/navigation/${navigation.navigationKey}` as Route,
  icon: PanelLeft,
}));

const adminNavItems: NavMainItem[] = [
  {
    title: "Users",
    url: "/admin",
    icon: Users,
    isActive: true,
  },
  {
    title: "Teams",
    url: "/admin/teams",
    icon: Building2,
  },
  {
    title: "Alerts",
    url: ADMIN_ALERTS_PATH,
    icon: Bell,
    isActive: true,
    items: [
      {
        title: "All alerts",
        url: ADMIN_ALERTS_PATH,
        icon: Bell,
      },
      {
        title: "Notifications",
        url: ADMIN_NOTIFICATIONS_PATH,
        icon: BellRing,
      },
      {
        title: "Heartbeats",
        url: ADMIN_HEARTBEATS_PATH,
        icon: HeartPulse,
      },
    ],
  },
  {
    title: "Blocked emails",
    url: "/admin/blocked-emails",
    icon: ShieldOff,
  },
  {
    title: "Debug",
    url: "/admin/debug",
    icon: Bug,
  },
  {
    title: "Scheduled Jobs",
    url: "/admin/jobs",
    icon: CalendarClock,
  },
  {
    title: "System",
    url: "/admin/system",
    icon: Zap,
  },
  {
    title: "OAuth apps",
    url: "/admin/oauth-apps",
    icon: Plug,
  },
  {
    title: "Internal API",
    url: "/admin/api",
    icon: Terminal,
  },
  {
    title: "CMS",
    url: "/admin/cms",
    icon: FileText,
    isActive: true,
    items: [
      {
        title: "Overview",
        url: "/admin/cms",
        icon: FileText,
      },
      ...cmsCollectionItems,
      {
        title: "Media Library",
        url: "/admin/cms/media",
        icon: Image,
      },
      ...cmsNavigationItems,
      {
        title: "Tags",
        url: "/admin/cms/tags",
        icon: Tags,
      },
    ],
  },
]

export function AdminSidebar({
  serverSession,
  billingEnabled,
  alertsBadge,
  heartbeatsBadge,
  ...props
}: AdminSidebarProps) {
  const clientSession = useSessionStore((store) => store.session)
  const session = clientSession ?? serverSession
  // Admin routes have no `[teamSlug]`, so the selected team decides the path.
  const billingUrl = getSidebarBillingUrl({ session, billingEnabled })
  const subItemBadges: Partial<Record<string, ReactNode>> = {
    [ADMIN_ALERTS_PATH]: alertsBadge,
    [ADMIN_HEARTBEATS_PATH]: heartbeatsBadge,
  }
  const navItems = adminNavItems.map((item) =>
    item.url === ADMIN_ALERTS_PATH
      ? {
          ...item,
          badge: <>{alertsBadge}{heartbeatsBadge}</>,
          items: item.items?.map((subItem) => ({ ...subItem, badge: subItemBadges[subItem.url] })),
        }
      : item,
  )

  return (
    <Sidebar
      collapsible="icon"
      role="navigation"
      aria-label="Admin navigation"
      {...props}
    >
      <SidebarContent>
        <SidebarGroup>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                className="pointer-events-none"
                tooltip="Admin Panel"
              >
                <Shield size={24} />
                <span className="text-lg font-bold">Admin Panel</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>
        <NavMain items={navItems} />
      </SidebarContent>
      <SidebarFooter>
        <NavUser session={session} billingUrl={billingUrl} />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  )
}

interface AdminSidebarProps extends React.ComponentProps<typeof Sidebar> {
  serverSession: SessionValidationResult;
  // Server-evaluated isBillingEnabled() from @/flags, the same value the app sidebar gets.
  billingEnabled: boolean;
  // The unread alerts count and the down heartbeats count. The layout streams each behind its own Suspense.
  alertsBadge: ReactNode;
  heartbeatsBadge: ReactNode;
}
