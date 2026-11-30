import { Bell } from "lucide-react";
import type { Metadata } from "next";
import type { SearchParams } from "nuqs/server";

import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { ADMIN_ALERTS_PATH } from "@/constants";
import { Link } from "@/i18n/navigation";
import { countUnreadAdminAlerts, listAdminAlerts } from "@/lib/admin-alerts/admin-alerts";
import type { AdminAlertSeverity } from "@/lib/admin-alerts/alert-kinds";
import {
  ADMIN_ALERT_LIST_DEFAULT_LIMIT,
  ADMIN_ALERT_LIST_STATES,
  type AdminAlertListState,
} from "@/lib/admin-alerts/alert-rules";
import { requireAdminOrRedirectHome } from "@/utils/auth-redirect";

import { AlertFilters } from "./_components/alert-filters";
import { MarkAllAlertsReadButton } from "./_components/alert-read-buttons";
import { loadAdminAlertSearchParams, serializeAdminAlertSearchParams } from "./_components/alert-search-params";
import { AlertsTable } from "./_components/alerts-table";

export const metadata: Metadata = {
  title: "Alerts | Admin",
  description: "Errors and warnings that staff must act on",
};

export default async function AdminAlertsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  await requireAdminOrRedirectHome();

  const { severity, state, cursor } = await loadAdminAlertSearchParams(searchParams);
  const [page, unread] = await Promise.all([
    listAdminAlerts({
      severity: severity ?? undefined,
      state,
      cursor: cursor ?? undefined,
      limit: ADMIN_ALERT_LIST_DEFAULT_LIMIT,
    }),
    countUnreadAdminAlerts(),
  ]);

  return (
    <>
      <PageHeader
        items={[
          { href: "/admin", label: "Admin" },
          { href: ADMIN_ALERTS_PATH, label: "Alerts" },
        ]}
      />
      <main className="flex w-full min-w-0 flex-col gap-6 p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex flex-col gap-1">
            <h1 className="text-3xl font-bold">Alerts</h1>
            <p className="text-sm text-muted-foreground">
              Errors and warnings that need an action from staff. A repeat of the same alert adds
              to its count and marks it unread again.
            </p>
          </div>
          {/* The Read list shows no unread rows, so a bulk read there would mark rows staff cannot see. */}
          {state === ADMIN_ALERT_LIST_STATES.READ ? null : (
            <MarkAllAlertsReadButton
              severity={severity}
              unreadCount={severity ? unread.bySeverity[severity] : unread.total}
            />
          )}
        </div>
        <AlertFilters severity={severity} state={state} />
        {page.alerts.length > 0 ? (
          <AlertsTable alerts={page.alerts} />
        ) : (
          <EmptyState isNothingUnread={state === ADMIN_ALERT_LIST_STATES.UNREAD && !severity} />
        )}
        <AlertPagination
          severity={severity}
          state={state}
          cursor={cursor}
          nextCursor={page.nextCursor}
        />
      </main>
    </>
  );
}

// Cursor pages only go forward. "First page" drops the cursor and keeps the filters.
function AlertPagination({
  severity,
  state,
  cursor,
  nextCursor,
}: {
  severity: AdminAlertSeverity | null;
  state: AdminAlertListState;
  cursor: string | null;
  nextCursor: string | null;
}) {
  if (!cursor && !nextCursor) {
    return null;
  }

  return (
    <nav aria-label="Alert pages" className="flex justify-end gap-2">
      {cursor ? (
        <Link
          href={serializeAdminAlertSearchParams(ADMIN_ALERTS_PATH, { severity, state })}
          prefetch={false}
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          First page
        </Link>
      ) : null}
      {nextCursor ? (
        <Link
          href={serializeAdminAlertSearchParams(ADMIN_ALERTS_PATH, { severity, state, cursor: nextCursor })}
          prefetch={false}
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          Next page
        </Link>
      ) : null}
    </nav>
  );
}

// "Nothing needs an action" is true only with no severity filter: other severities can still be unread.
function EmptyState({ isNothingUnread }: { isNothingUnread: boolean }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-md border border-dashed px-6 py-12 text-center">
      <Bell className="size-8 text-muted-foreground" aria-hidden />
      <p className="font-medium">No alerts</p>
      <p className="text-sm text-muted-foreground">
        {isNothingUnread
          ? "Nothing needs an action now. New errors and warnings show here."
          : "No alerts match these filters."}
      </p>
    </div>
  );
}
