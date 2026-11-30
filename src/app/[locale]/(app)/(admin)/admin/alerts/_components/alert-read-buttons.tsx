"use client";

import { useAction } from "next-safe-action/hooks";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import type { AdminAlertSeverity } from "@/lib/admin-alerts/alert-kinds";
import { ADMIN_ALERT_BULK_READ_TARGETS, MARK_ADMIN_ALERT_READ_RESULTS } from "@/lib/admin-alerts/alert-rules";

import {
  markAdminAlertReadAction,
  markAllAdminAlertsReadAction,
} from "../../_actions/admin-alert-actions";

export function MarkAlertReadButton({ alertId, count }: { alertId: string; count: number }) {
  const router = useRouter();

  const { execute, isExecuting } = useAction(markAdminAlertReadAction, {
    onError: ({ error }) => {
      toast.error(error.serverError?.message || "Could not mark the alert read.");
    },
    onSuccess: ({ data }) => {
      if (data?.result === MARK_ADMIN_ALERT_READ_RESULTS.COUNT_CHANGED) {
        toast.info("This alert occurred again, so it stays unread. Check the new count.");
      }
      router.refresh();
    },
  });

  return (
    <Button size="sm" variant="outline" disabled={isExecuting} onClick={() => execute({ alertId, count })}>
      Mark read
    </Button>
  );
}

export function MarkAllAlertsReadButton({
  severity,
  unreadCount,
}: {
  /** The severity filter of the page. Null marks every unread alert read. */
  severity: AdminAlertSeverity | null;
  unreadCount: number;
}) {
  const router = useRouter();

  const { execute, isExecuting } = useAction(markAllAdminAlertsReadAction, {
    onError: ({ error }) => {
      toast.error(error.serverError?.message || "Could not mark the alerts read.");
    },
    onSuccess: ({ data }) => {
      const count = data?.count ?? 0;

      toast.success(`Marked ${count} ${count === 1 ? "alert" : "alerts"} read.`);
      router.refresh();
    },
  });

  return (
    <Button
      size="sm"
      variant="outline"
      disabled={isExecuting || unreadCount === 0}
      onClick={() => execute({ severity: severity ?? ADMIN_ALERT_BULK_READ_TARGETS.ALL })}
    >
      {unreadCount > 0 ? `Mark all read (${unreadCount})` : "Mark all read"}
    </Button>
  );
}
