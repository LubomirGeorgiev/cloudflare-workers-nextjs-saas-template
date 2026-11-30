import "server-only";

import { and, count, desc, eq, isNotNull, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { cache } from "react";

import { getDB } from "@/db";
import { adminAlertTable, type AdminAlert } from "@/db/schema";
import { ADMIN_ALERT_SEVERITIES, type AdminAlertSeverity } from "@/lib/admin-alerts/alert-kinds";
import {
  ADMIN_ALERT_BULK_READ_TARGETS,
  ADMIN_ALERT_LIST_STATES,
  MARK_ADMIN_ALERT_READ_RESULTS,
  decodeAlertCursor,
  encodeAlertCursor,
  selectAlertHref,
  selectAlertTitle,
  selectExpiredAlertCutoffs,
  type AdminAlertBulkReadTarget,
  type AdminAlertCursor,
  type AdminAlertListState,
  type MarkAdminAlertReadResult,
} from "@/lib/admin-alerts/alert-rules";

/** Unread first, then the newest `lastSeenAt`. `id` breaks ties, so the cursor order is total. */
export async function listAdminAlerts({
  severity,
  teamId,
  state,
  cursor,
  limit,
}: ListAdminAlertsParams): Promise<AdminAlertPage> {
  const decodedCursor = cursor ? decodeAlertCursor(cursor) : null;

  const rows = await getDB()
    .select()
    .from(adminAlertTable)
    .where(and(
      severity ? eq(adminAlertTable.severity, severity) : undefined,
      teamId ? eq(adminAlertTable.teamId, teamId) : undefined,
      stateCondition(state),
      decodedCursor ? afterCursor(decodedCursor) : undefined,
    ))
    .orderBy(isReadOrder(), desc(adminAlertTable.lastSeenAt), desc(adminAlertTable.id))
    // One extra row tells whether a next page exists.
    .limit(limit + 1);

  const pageRows = rows.slice(0, limit);
  const lastRow = pageRows.at(-1);

  return {
    alerts: pageRows.map(toListItem),
    nextCursor: rows.length > limit && lastRow
      ? encodeAlertCursor({ isRead: lastRow.readAt !== null, lastSeenAt: lastRow.lastSeenAt, id: lastRow.id })
      : null,
  };
}

/** The unread alerts of each severity, and their total, for the sidebar badge. One read per request. */
export const countUnreadAdminAlerts = cache(async (): Promise<AdminAlertUnreadCount> => {
  const rows = await getDB()
    .select({ severity: adminAlertTable.severity, value: count() })
    .from(adminAlertTable)
    .where(isNull(adminAlertTable.readAt))
    .groupBy(adminAlertTable.severity);

  // A severity with no unread rows has no group, so each one starts at 0.
  const bySeverity: Record<AdminAlertSeverity, number> = {
    [ADMIN_ALERT_SEVERITIES.ERROR]: 0,
    [ADMIN_ALERT_SEVERITIES.WARNING]: 0,
  };

  for (const row of rows) {
    bySeverity[row.severity] = row.value;
  }

  return {
    total: rows.reduce((sum, row) => sum + row.value, 0),
    bySeverity,
  };
});

/**
 * Marks one alert read when its `count` is still the one the caller saw. A changed count means a
 * new occurrence that the caller did not see, so the alert stays unread. A read alert keeps the
 * first reader.
 */
export async function markAdminAlertRead({
  alertId,
  count: observedCount,
  userId,
  now = new Date(),
}: {
  alertId: string;
  count: number;
  userId: string;
  now?: Date;
}): Promise<MarkAdminAlertReadResult> {
  const db = getDB();
  const updated = await db
    .update(adminAlertTable)
    .set({ readAt: now, readByUserId: userId, updatedAt: now })
    .where(and(
      eq(adminAlertTable.id, alertId),
      isNull(adminAlertTable.readAt),
      eq(adminAlertTable.count, observedCount),
    ))
    .returning({ id: adminAlertTable.id });

  if (updated.length > 0) {
    return MARK_ADMIN_ALERT_READ_RESULTS.MARKED;
  }

  const [existing] = await db
    .select({ readAt: adminAlertTable.readAt })
    .from(adminAlertTable)
    .where(eq(adminAlertTable.id, alertId))
    .limit(1);

  if (!existing) {
    return MARK_ADMIN_ALERT_READ_RESULTS.NOT_FOUND;
  }

  return existing.readAt === null
    ? MARK_ADMIN_ALERT_READ_RESULTS.COUNT_CHANGED
    : MARK_ADMIN_ALERT_READ_RESULTS.ALREADY_READ;
}

/** Marks the unread alerts of the target read. Returns how many changed. */
export async function markAllAdminAlertsRead({
  userId,
  target,
  now = new Date(),
}: {
  userId: string;
  target: AdminAlertBulkReadTarget;
  now?: Date;
}): Promise<number> {
  const result = await getDB()
    .update(adminAlertTable)
    .set({ readAt: now, readByUserId: userId, updatedAt: now })
    .where(and(
      isNull(adminAlertTable.readAt),
      target === ADMIN_ALERT_BULK_READ_TARGETS.ALL ? undefined : eq(adminAlertTable.severity, target),
    ));

  return result.meta.changes;
}

/** The retention rule as SQL: `lastSeenAt` is before the cutoff of the row state (`selectExpiredAlertCutoffs`). */
export function isExpiredAdminAlert({ now }: { now: Date }): SQL | undefined {
  const { readBefore, unreadWarningBefore } = selectExpiredAlertCutoffs({ now });

  return or(
    and(isNotNull(adminAlertTable.readAt), lt(adminAlertTable.lastSeenAt, readBefore)),
    and(
      isNull(adminAlertTable.readAt),
      eq(adminAlertTable.severity, ADMIN_ALERT_SEVERITIES.WARNING),
      lt(adminAlertTable.lastSeenAt, unreadWarningBefore),
    ),
  );
}

function stateCondition(state: AdminAlertListState): SQL | undefined {
  if (state === ADMIN_ALERT_LIST_STATES.UNREAD) {
    return isNull(adminAlertTable.readAt);
  }

  if (state === ADMIN_ALERT_LIST_STATES.READ) {
    return isNotNull(adminAlertTable.readAt);
  }

  return undefined;
}

// 0 for unread and 1 for read, so an ascending sort puts unread rows first.
function isReadOrder(): SQL {
  return sql`(${adminAlertTable.readAt} IS NOT NULL)`;
}

// The rows after the cursor in the list order: read state, then `lastSeenAt` down, then `id` down.
function afterCursor({ isRead, lastSeenAt, id }: AdminAlertCursor): SQL | undefined {
  const laterInGroup = or(
    lt(adminAlertTable.lastSeenAt, lastSeenAt),
    and(eq(adminAlertTable.lastSeenAt, lastSeenAt), lt(adminAlertTable.id, id)),
  );

  if (isRead) {
    return and(isNotNull(adminAlertTable.readAt), laterInGroup);
  }

  return or(isNotNull(adminAlertTable.readAt), and(isNull(adminAlertTable.readAt), laterInGroup));
}

function toListItem(row: AdminAlert): AdminAlertListItem {
  return {
    ...row,
    title: selectAlertTitle(row.kind),
    href: selectAlertHref({ subjectType: row.subjectType, subjectId: row.subjectId }),
  };
}

interface ListAdminAlertsParams {
  severity?: AdminAlertSeverity;
  teamId?: string;
  state: AdminAlertListState;
  /** The `nextCursor` of the page before. A cursor that does not decode starts at the top. */
  cursor?: string;
  /** The caller bounds it: `adminAlertListFilterFields` and `adminListAlertsQuerySchema`. */
  limit: number;
}

export interface AdminAlertListItem extends AdminAlert {
  title: string;
  /** The admin page of the subject, without a locale prefix. */
  href: string;
}

interface AdminAlertPage {
  alerts: AdminAlertListItem[];
  nextCursor: string | null;
}

interface AdminAlertUnreadCount {
  total: number;
  bySeverity: Record<AdminAlertSeverity, number>;
}
