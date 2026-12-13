import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { ADMIN_ALERTS_PATH } from "@/constants";
import { Link } from "@/i18n/navigation";
import { getAdminAlert } from "@/lib/admin-alerts/admin-alerts";
import { listAdminAlertComments, listMentionableAdmins } from "@/lib/admin-alerts/alert-comments";
import { selectAdminAlertPath } from "@/lib/admin-alerts/alert-rules";
import { requireAdminOrRedirectHome } from "@/utils/auth-redirect";

import { AlertSummary } from "./_components/alert-summary";
import { CommentThread } from "./_components/comment-thread";

export const metadata: Metadata = {
  title: "Alert | Admin",
  description: "One admin alert and the comments of staff on it",
};

export default async function AdminAlertPage({ params }: { params: Promise<{ alertId: string }> }) {
  const session = await requireAdminOrRedirectHome();
  const { alertId } = await params;
  const [alert, comments, admins] = await Promise.all([
    getAdminAlert(alertId),
    listAdminAlertComments({ alertId }),
    listMentionableAdmins(),
  ]);

  // A link can outlive its alert: the retention sweep deletes old rows and their comments.
  if (!alert) {
    notFound();
  }

  return (
    <>
      <PageHeader
        items={[
          { href: "/admin", label: "Admin" },
          { href: ADMIN_ALERTS_PATH, label: "Alerts" },
          { href: selectAdminAlertPath(alertId), label: alert.title },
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
        <AlertSummary alert={alert} />
        <CommentThread
          alertId={alert.id}
          comments={comments}
          admins={admins}
          currentUserId={session.userId}
        />
      </main>
    </>
  );
}
