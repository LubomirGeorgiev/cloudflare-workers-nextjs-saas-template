import { Bell } from "lucide-react";
import type { Metadata } from "next";
import { NuqsAdapter } from "nuqs/adapters/next/app";
import type { SearchParams } from "nuqs/server";

import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { ADMIN_ALERTS_PATH } from "@/constants";
import { Link } from "@/i18n/navigation";
import {
  countAdminAlertsToMarkRead,
  listAdminAlertMachines,
  listAdminAlerts,
} from "@/lib/admin-alerts/admin-alerts";
import { hasNarrowingAlertFilter } from "@/lib/admin-alerts/alert-list-filter";
import {
  ADMIN_ALERT_BULK_READ_TARGETS,
  ADMIN_ALERT_LIST_DEFAULT_LIMIT,
  ADMIN_ALERT_LIST_STATES,
} from "@/lib/admin-alerts/alert-rules";
import { requireAdminOrRedirectHome } from "@/utils/auth-redirect";

import { AlertFilters } from "./_components/alert-filters";
import { MarkAllAlertsReadButton } from "./_components/alert-read-buttons";
import { AlertSearchBar } from "./_components/alert-search-bar";
import {
  loadAdminAlertSearchParams,
  serializeAdminAlertSearchParams,
  type AdminAlertSearchParams,
} from "./_components/alert-search-params";
import { AlertsTable } from "./_components/alerts-table";

export const metadata: Metadata = {
  title: "Alerts | Admin",
  description: "Errors and warnings that staff must act on",
};

export default async function AdminAlertsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const session = await requireAdminOrRedirectHome();

  const params = await loadAdminAlertSearchParams(searchParams);
  const { severity, state } = params;
  const [page, markReadCount, machines] = await Promise.all([
    listAdminAlerts({ ...params, limit: ADMIN_ALERT_LIST_DEFAULT_LIMIT, viewerUserId: session.userId }),
    countAdminAlertsToMarkRead({
      ...params,
      target: severity ?? ADMIN_ALERT_BULK_READ_TARGETS.ALL,
      userId: session.userId,
    }),
    listAdminAlertMachines(),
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
        {/* One adapter, so the button sends the same filters as the filter bar shows. */}
        <NuqsAdapter>
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex flex-col gap-1">
              <h1 className="text-3xl font-bold">Alerts</h1>
              <p className="text-sm text-muted-foreground">
                Errors and warnings that need an action from staff. A repeat of the same alert adds
                to its count and marks it unread again.
              </p>
            </div>
            {/* The Read list shows no unread rows, so a bulk read there would mark rows staff cannot see. */}
            {state === ADMIN_ALERT_LIST_STATES.READ ? null : <MarkAllAlertsReadButton markReadCount={markReadCount} />}
          </div>
          <div className="flex flex-col gap-3">
            <AlertFilters />
            <AlertSearchBar machines={machines} />
          </div>
        </NuqsAdapter>
        {page.alerts.length > 0 ? (
          <AlertsTable alerts={page.alerts} />
        ) : (
          <EmptyState
            isNothingUnread={state === ADMIN_ALERT_LIST_STATES.UNREAD && !severity && !hasNarrowingAlertFilter(params)}
          />
        )}
        <AlertPagination params={params} nextCursor={page.nextCursor} />
      </main>
    </>
  );
}

// Cursor pages only go forward. "First page" drops the cursor and keeps the filters.
function AlertPagination({
  params,
  nextCursor,
}: {
  params: AdminAlertSearchParams;
  nextCursor: string | null;
}) {
  if (!params.cursor && !nextCursor) {
    return null;
  }

  return (
    <nav aria-label="Alert pages" className="flex justify-end gap-2">
      {params.cursor ? (
        <Link
          href={serializeAdminAlertSearchParams(ADMIN_ALERTS_PATH, { ...params, cursor: null })}
          prefetch={false}
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          First page
        </Link>
      ) : null}
      {nextCursor ? (
        <Link
          href={serializeAdminAlertSearchParams(ADMIN_ALERTS_PATH, { ...params, cursor: nextCursor })}
          prefetch={false}
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          Next page
        </Link>
      ) : null}
    </nav>
  );
}

// "Nothing needs an action" is true only with no other filter: other unread alerts can still exist.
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
