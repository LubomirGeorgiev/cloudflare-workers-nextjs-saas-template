import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Link } from "@/i18n/navigation";
import type { AdminAlertListItem } from "@/lib/admin-alerts/admin-alerts";
import {
  ADMIN_ALERT_SEVERITIES,
  ADMIN_ALERT_SEVERITY_LABELS,
  ADMIN_ALERT_SUBJECT_TYPES,
  selectAdminAlertKindSource,
  type AdminAlertSource,
} from "@/lib/admin-alerts/alert-kinds";
import { selectAlertHref } from "@/lib/admin-alerts/alert-rules";

import { RelativeDateCell } from "../../../_components/relative-date-cell";
import { selectAlertOrigin } from "../../_components/alert-display";
import { MarkAlertReadButton } from "../../_components/alert-read-buttons";
import { CopyToClipboardButton } from "@/components/copy-to-clipboard-button";

/** The header and the facts of one alert: what, where from, how often, and the read state. */
export function AlertSummary({ alert }: { alert: AdminAlertListItem }) {
  const isUnread = alert.readAt === null;
  const { originLine, detailsLine } = selectAlertOrigin(alert);

  return (
    <Card>
      <CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={alert.severity === ADMIN_ALERT_SEVERITIES.ERROR ? "destructive" : "warning"}>
              {ADMIN_ALERT_SEVERITY_LABELS[alert.severity]}
            </Badge>
            {isUnread ? <Badge variant="outline">Unread</Badge> : null}
          </div>
          <h1 className="break-words text-2xl font-bold sm:text-3xl">{alert.title}</h1>
          {originLine ? <p className="text-sm text-muted-foreground">{originLine}</p> : null}
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <CopyToClipboardButton value={alert.alertUrl} label="Copy link" showLabel />
          {isUnread ? <MarkAlertReadButton alertId={alert.id} count={alert.count} /> : null}
        </div>
      </CardHeader>
      <CardContent>
        <dl className="grid gap-x-6 gap-y-4 text-sm sm:grid-cols-2">
          <Fact label="Kind">
            <span className="font-mono text-xs">{alert.kind}</span>
          </Fact>
          <Fact label="Source">{SOURCE_LABELS[selectAdminAlertKindSource(alert.kind)]}</Fact>
          <Fact label="Subject">
            <Link href={alert.href} prefetch={false} className="break-all underline underline-offset-4">
              {alert.subjectId ?? "Open the subject page"}
            </Link>
          </Fact>
          {alert.teamId ? (
            <Fact label="Team">
              <Link
                href={selectAlertHref({ subjectType: ADMIN_ALERT_SUBJECT_TYPES.TEAM, subjectId: alert.teamId })}
                prefetch={false}
                className="break-all underline underline-offset-4"
              >
                {alert.teamId}
              </Link>
            </Fact>
          ) : null}
          <Fact label="Count">
            <span className="tabular-nums">×{alert.count}</span>
          </Fact>
          <Fact label="First seen">
            <RelativeDateCell value={alert.firstSeenAt} />
          </Fact>
          <Fact label="Last seen">
            <RelativeDateCell value={alert.lastSeenAt} />
          </Fact>
          <Fact label="Status">
            {isUnread ? "Unread" : (
              <span className="flex flex-wrap gap-1">
                Read <RelativeDateCell value={alert.readAt} />
              </span>
            )}
          </Fact>
          {detailsLine ? (
            <Fact label="Details" isWide>
              <span className="break-all font-mono text-xs">{detailsLine}</span>
            </Fact>
          ) : null}
        </dl>
      </CardContent>
    </Card>
  );
}

function Fact({ label, isWide = false, children }: { label: string; isWide?: boolean; children: ReactNode }) {
  return (
    <div className={isWide ? "flex flex-col gap-1 sm:col-span-2" : "flex flex-col gap-1"}>
      <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

const SOURCE_LABELS = {
  internal: "Internal: this app found it",
  external: "External: an alert or a heartbeat from your machines",
} as const satisfies Record<AdminAlertSource, string>;
