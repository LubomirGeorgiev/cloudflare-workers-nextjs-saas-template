import { ArrowLeft, SearchX } from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { ADMIN_ALERTS_PATH } from "@/constants";
import { Link } from "@/i18n/navigation";

// The alert page calls `notFound()` for an unknown id, so a stale link gets HTTP 404 and this view.
export default function AdminAlertNotFound() {
  return (
    <>
      <PageHeader
        items={[
          { href: "/admin", label: "Admin" },
          { href: ADMIN_ALERTS_PATH, label: "Alerts" },
        ]}
      />
      <main className="flex w-full min-w-0 max-w-4xl flex-col gap-6 p-4 sm:p-6">
        <Link
          href={ADMIN_ALERTS_PATH}
          prefetch={false}
          className={buttonVariants({ variant: "ghost", size: "sm", className: "self-start" })}
        >
          <ArrowLeft aria-hidden />
          All alerts
        </Link>
        <div className="flex flex-col items-center gap-2 rounded-md border border-dashed px-6 py-12 text-center">
          <SearchX className="size-8 text-muted-foreground" aria-hidden />
          <h1 className="font-medium">Alert not found</h1>
          <p className="text-sm text-muted-foreground">
            This alert does not exist or was deleted by the retention sweep.
          </p>
        </div>
      </main>
    </>
  );
}
