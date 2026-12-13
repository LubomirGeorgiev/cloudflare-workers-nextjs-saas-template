import { ArrowRight } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Link } from "@/i18n/navigation";
import type { AdminAlertListItem } from "@/lib/admin-alerts/admin-alerts";
import { ADMIN_ALERT_SEVERITIES } from "@/lib/admin-alerts/alert-kinds";
import { cn } from "@/lib/utils";

import { RelativeDateCell } from "../../_components/relative-date-cell";
import { selectAlertOrigin } from "./alert-display";
import { MarkAlertReadButton } from "./alert-read-buttons";
import { CopyToClipboardButton } from "@/components/copy-to-clipboard-button";

export function AlertsTable({ alerts }: { alerts: AdminAlertListItem[] }) {
  return (
    <div className="rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Severity</TableHead>
            <TableHead>Alert</TableHead>
            <TableHead>Count</TableHead>
            <TableHead>First seen</TableHead>
            <TableHead>Last seen</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {alerts.map((alert) => (
            <AlertRow key={alert.id} alert={alert} />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function AlertRow({ alert }: { alert: AdminAlertListItem }) {
  const isUnread = alert.readAt === null;
  const { originLine, detailsLine } = selectAlertOrigin(alert);

  return (
    <TableRow className={cn(!isUnread && "text-muted-foreground")}>
      <TableCell>
        {alert.severity === ADMIN_ALERT_SEVERITIES.ERROR
          ? <Badge variant="destructive">Error</Badge>
          : <Badge variant="warning">Warning</Badge>}
      </TableCell>
      <TableCell className="min-w-56">
        <Link
          href={alert.alertPath}
          prefetch={false}
          className={cn("underline-offset-4 hover:underline", isUnread && "font-medium text-foreground")}
        >
          {alert.title}
        </Link>
        {originLine ? <div className="mt-1 text-sm">{originLine}</div> : null}
        {alert.subjectId ? (
          <div className="mt-1 font-mono text-xs text-muted-foreground">{alert.subjectId}</div>
        ) : null}
        {detailsLine ? (
          <div className="mt-1 font-mono text-xs text-muted-foreground">{detailsLine}</div>
        ) : null}
      </TableCell>
      <TableCell className="tabular-nums">×{alert.count}</TableCell>
      <TableCell className="whitespace-nowrap">
        <RelativeDateCell value={alert.firstSeenAt} />
      </TableCell>
      <TableCell className="whitespace-nowrap">
        <RelativeDateCell value={alert.lastSeenAt} />
      </TableCell>
      <TableCell className="whitespace-nowrap">
        {isUnread ? (
          <Badge variant="outline">Unread</Badge>
        ) : (
          <span className="flex flex-col text-xs">
            <span>Read</span>
            <RelativeDateCell value={alert.readAt} />
          </span>
        )}
      </TableCell>
      <TableCell>
        <div className="flex items-center justify-end gap-2">
          <CopyToClipboardButton value={alert.alertUrl} label="Copy link" />
          <Link
            href={alert.href}
            prefetch={false}
            className={buttonVariants({ variant: "ghost", size: "sm" })}
          >
            Subject
            <ArrowRight aria-hidden />
          </Link>
          {isUnread ? <MarkAlertReadButton alertId={alert.id} count={alert.count} /> : null}
        </div>
      </TableCell>
    </TableRow>
  );
}
