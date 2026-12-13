"use client"

import { ChevronRight } from "lucide-react"

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from "@/components/ui/sidebar"
import { Link } from "@/i18n/navigation"
import { useTranslations } from "@/i18n/client"
import type { NavItem, NavMainItem } from "./app-sidebar-data"

type Props = {
  items: NavMainItem[]
}

export function NavMain({
  items,
}: Props) {
  const { setOpenMobile } = useSidebar()
  const t = useTranslations("Client.Sidebar")

  // Translate a nav item title from its stable `titleKey`, falling back to the
  // English `title` from the data builder when the key is missing.
  const label = (item: Pick<NavItem, "title" | "titleKey">) =>
    item.titleKey ? t(`nav.${item.titleKey}`) : item.title

  return (
    <SidebarGroup>
      <SidebarGroupLabel>{t("groups.platform")}</SidebarGroupLabel>
      <SidebarMenu>
        {items.map((item) => {
          const itemLabel = label(item)

          // If there are no child items, render a direct link
          if (!item.items?.length) {
            return (
              <SidebarMenuItem key={item.title}>
                <SidebarMenuButton
                  tooltip={itemLabel}
                  render={
                    <Link
                      href={item.url}
                      prefetch={false}
                      onClick={() => setOpenMobile(false)}
                    />
                  }
                >
                    {item.icon && <item.icon />}
                    <span>{itemLabel}</span>
                </SidebarMenuButton>
                {item.badge && <SidebarMenuBadge className="px-0">{item.badge}</SidebarMenuBadge>}
              </SidebarMenuItem>
            )
          }

          // Otherwise render the collapsible menu
          return (
            <Collapsible
              key={item.title}
              render={<SidebarMenuItem />}
              defaultOpen={item.isActive}
              className="group/collapsible"
            >
                <CollapsibleTrigger
                  render={<SidebarMenuButton tooltip={itemLabel} />}
                >
                    {item.icon && <item.icon />}
                    <span className="flex-1 truncate">{itemLabel}</span>
                    {item.badge && (
                      // The sub-items show the same badges while the parent is open.
                      <span className="flex items-center gap-1 group-data-open/collapsible:hidden group-data-[collapsible=icon]:hidden">
                        {item.badge}
                      </span>
                    )}
                    <ChevronRight className="ml-auto transition-transform duration-200 group-data-open/collapsible:rotate-90" />
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <SidebarMenuSub>
                    {item.items?.map((subItem) => (
                      <SidebarMenuSubItem key={subItem.title}>
                        <SidebarMenuSubButton
                          render={
                            subItem.url.startsWith('/') ? (
                              <Link
                                href={subItem.url}
                                prefetch={false}
                                onClick={() => setOpenMobile(false)}
                              />
                            ) : (
                              <a
                                href={subItem.url}
                                onClick={() => setOpenMobile(false)}
                              />
                            )
                          }
                        >
                              <span className="flex-1 truncate">{label(subItem)}</span>
                              {subItem.badge}
                        </SidebarMenuSubButton>
                      </SidebarMenuSubItem>
                    ))}
                  </SidebarMenuSub>
                </CollapsibleContent>
            </Collapsible>
          )
        })}
      </SidebarMenu>
    </SidebarGroup>
  )
}
