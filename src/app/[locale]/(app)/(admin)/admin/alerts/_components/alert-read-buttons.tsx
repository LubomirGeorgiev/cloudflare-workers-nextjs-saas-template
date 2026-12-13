"use client";

import { useAction } from "next-safe-action/hooks";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { hasNarrowingAlertFilter } from "@/lib/admin-alerts/alert-list-filter";
import { ADMIN_ALERT_BULK_READ_TARGETS, MARK_ADMIN_ALERT_READ_RESULTS } from "@/lib/admin-alerts/alert-rules";

import {
  markAdminAlertReadAction,
  markAllAdminAlertsReadAction,
} from "../../_actions/admin-alert-actions";

import { useAlertListParams } from "./use-alert-list-params";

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
  markReadCount,
}: {
  /** From `countAdminAlertsToMarkRead` for the filters of the page. */
  markReadCount: number;
}) {
  const router = useRouter();
  // The nuqs state of the filter bar, so a click sends search text that is still in the debounce.
  const { params } = useAlertListParams();
  const isNarrowed = hasNarrowingAlertFilter(params);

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
      disabled={isExecuting || markReadCount === 0}
      onClick={() => execute({
        severity: params.severity ?? ADMIN_ALERT_BULK_READ_TARGETS.ALL,
        source: params.source ?? undefined,
        kind: params.kind ?? undefined,
        subjectId: params.subjectId ?? undefined,
        comments: params.comments ?? undefined,
        lastSeen: params.lastSeen ?? undefined,
        q: params.q ?? undefined,
      })}
    >
      {markAllLabel({ count: markReadCount, isNarrowed })}
    </Button>
  );
}

function markAllLabel({ count, isNarrowed }: { count: number; isNarrowed: boolean }): string {
  if (isNarrowed) {
    return count > 0 ? `Mark ${count} matching read` : "Mark matching read";
  }

  return count > 0 ? `Mark all read (${count})` : "Mark all read";
}
