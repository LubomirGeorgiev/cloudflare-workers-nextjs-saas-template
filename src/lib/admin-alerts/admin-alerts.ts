import "server-only";

import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  notInArray,
  or,
  sql,
  type SQL,
  type SQLWrapper,
} from "drizzle-orm";
import { cache } from "react";

import { getDB } from "@/db";
import {
  adminAlertCommentTable,
  adminAlertTable,
  apiKeyTable,
  heartbeatCheckTable,
  type AdminAlert,
} from "@/db/schema";
import {
  ADMIN_ALERT_SEVERITIES,
  ADMIN_ALERT_SUBJECT_TYPES,
  type AdminAlertSeverity,
} from "@/lib/admin-alerts/alert-kinds";
import { selectAdminAlertUrl } from "@/lib/admin-alerts/alert-links";
import {
  selectAlertListFilter,
  type AdminAlertListFilterDecision,
  type AdminAlertListFilterInput,
} from "@/lib/admin-alerts/alert-list-filter";
import {
  ADMIN_ALERT_BULK_READ_TARGETS,
  ADMIN_ALERT_LIST_STATES,
  MARK_ADMIN_ALERT_READ_RESULTS,
  decodeAlertCursor,
  encodeAlertCursor,
  selectAdminAlertPath,
  selectAlertHref,
  selectAlertTitle,
  selectExpiredAlertCutoffs,
  type AdminAlertBulkReadTarget,
  type AdminAlertCursor,
  type AdminAlertListState,
  type MarkAdminAlertReadResult,
} from "@/lib/admin-alerts/alert-rules";
import { LIKE_ESCAPE_CHARACTER } from "@/utils/escape-like";

// A bound on the machine filter query, far above a real count: live checks stop at
// `HEARTBEAT_CHECKS_MAX`, and keys at `MAX_API_KEYS_PER_USER` for each admin.
export const ADMIN_ALERT_MACHINES_MAX = 1000;

/**
 * Unread first, then the newest `lastSeenAt`. `id` breaks ties, so the cursor order is total. Each
 * item has the name of its ingest key, from a join in the same query. All filters are AND-ed.
 */
export async function listAdminAlerts({
  cursor,
  limit,
  now = new Date(),
  ...filter
}: ListAdminAlertsParams): Promise<AdminAlertPage> {
  const decodedCursor = cursor ? decodeAlertCursor(cursor) : null;

  const rows = await selectAlertsWithKeyName()
    .where(and(
      alertListCondition({ ...filter, now }),
      decodedCursor ? afterCursor(decodedCursor) : undefined,
    ))
    .orderBy(isReadOrder(), desc(adminAlertTable.lastSeenAt), desc(adminAlertTable.id))
    // One extra row tells whether a next page exists.
    .limit(limit + 1);

  const pageRows = rows.slice(0, limit);
  const lastRow = pageRows.at(-1)?.alert;

  return {
    alerts: pageRows.map(toListItem),
    nextCursor: rows.length > limit && lastRow
      ? encodeAlertCursor({ isRead: lastRow.readAt !== null, lastSeenAt: lastRow.lastSeenAt, id: lastRow.id })
      : null,
  };
}

/**
 * One alert with the name of its ingest key, or null when no alert has the id. Retention can delete
 * an alert, so a link to it can outlive it. One read per request.
 */
export const getAdminAlert = cache(async (alertId: string): Promise<AdminAlertListItem | null> => {
  const [row] = await selectAlertsWithKeyName()
    .where(eq(adminAlertTable.id, alertId))
    .limit(1);

  return row ? toListItem(row) : null;
});

/**
 * The ingest keys and heartbeat checks that are the subject of a stored alert, for the machine
 * filter. A revoked or deleted key, or a key of another admin, still has alerts, so the list comes
 * from the alerts and not from the live keys. The name is null when the key or check is gone.
 * Sorted by name, with the gone ones last.
 */
export const listAdminAlertMachines = cache(async (): Promise<AdminAlertMachine[]> => {
  const machineName = sql<string | null>`coalesce(${apiKeyTable.name}, ${heartbeatCheckTable.name})`;
  const rows = await getDB()
    .selectDistinct({
      subjectType: adminAlertTable.subjectType,
      subjectId: adminAlertTable.subjectId,
      keyName: apiKeyTable.name,
      checkName: heartbeatCheckTable.name,
    })
    .from(adminAlertTable)
    .leftJoin(apiKeyTable, subjectKeyJoin())
    .leftJoin(heartbeatCheckTable, and(
      eq(adminAlertTable.subjectType, ADMIN_ALERT_SUBJECT_TYPES.HEARTBEAT_CHECK),
      eq(heartbeatCheckTable.id, adminAlertTable.subjectId),
    ))
    .where(and(
      inArray(adminAlertTable.subjectType, MACHINE_SUBJECT_TYPES),
      isNotNull(adminAlertTable.subjectId),
    ))
    // One name order across both types, so a cap that bites cannot drop one whole type.
    .orderBy(
      sql`${machineName} is null`,
      asc(machineName),
      asc(adminAlertTable.subjectType),
      asc(adminAlertTable.subjectId),
    )
    .limit(ADMIN_ALERT_MACHINES_MAX);

  return rows.flatMap(({ subjectType, subjectId, keyName, checkName }) => subjectId
    ? [{ subjectType: subjectType as AdminAlertMachine["subjectType"], subjectId, name: keyName ?? checkName }]
    : []);
});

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

/**
 * The number of alerts that `markAllAdminAlertsRead` changes for the same filters, for the page
 * button. Both use `bulkReadCondition`, so the preview cannot drift from the mutation.
 */
export async function countAdminAlertsToMarkRead({
  now = new Date(),
  ...filter
}: AdminAlertBulkReadParams): Promise<number> {
  const [row] = await getDB()
    .select({ value: count() })
    .from(adminAlertTable)
    .where(bulkReadCondition({ ...filter, now }));

  return row?.value ?? 0;
}

/** Marks the unread alerts that match the list filters read. Returns how many changed. */
export async function markAllAdminAlertsRead({
  now = new Date(),
  ...filter
}: AdminAlertBulkReadParams): Promise<number> {
  const result = await getDB()
    .update(adminAlertTable)
    .set({ readAt: now, readByUserId: filter.userId, updatedAt: now })
    .where(bulkReadCondition({ ...filter, now }));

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

// The alert columns and the name of the ingest key of an external alert, in one query.
function selectAlertsWithKeyName() {
  return getDB()
    .select({ alert: adminAlertTable, subjectKeyName: apiKeyTable.name })
    .from(adminAlertTable)
    .leftJoin(apiKeyTable, subjectKeyJoin())
    .$dynamic();
}

function subjectKeyJoin(): SQL | undefined {
  return and(
    eq(adminAlertTable.subjectType, ADMIN_ALERT_SUBJECT_TYPES.INGEST_KEY),
    eq(apiKeyTable.id, adminAlertTable.subjectId),
  );
}

// The whole list filter. It needs the key join of `selectAlertsWithKeyName` for the key name search.
function alertListCondition({
  severity,
  teamId,
  state,
  ...input
}: Omit<ListAdminAlertsParams, "cursor" | "limit"> & { now: Date }): SQL | undefined {
  const decision = selectAlertListFilter(input);

  return and(
    severity ? eq(adminAlertTable.severity, severity) : undefined,
    teamId ? eq(adminAlertTable.teamId, teamId) : undefined,
    stateCondition(state),
    sourceCondition(decision.sourceKinds),
    decision.kind ? eq(adminAlertTable.kind, decision.kind) : undefined,
    decision.subjectId ? eq(adminAlertTable.subjectId, decision.subjectId) : undefined,
    decision.comments ? commentCondition(decision.comments) : undefined,
    decision.lastSeenAfter ? gte(adminAlertTable.lastSeenAt, decision.lastSeenAfter) : undefined,
    decision.search ? searchCondition(decision.search) : undefined,
  );
}

// The unread rows of the list filters. An UPDATE cannot join, so a subquery with the key join of
// `selectAlertsWithKeyName` picks the ids, and the key name search still works.
function bulkReadCondition({
  target,
  userId,
  ...filter
}: Omit<AdminAlertBulkReadParams, "now"> & { now: Date }): SQL {
  return inArray(
    adminAlertTable.id,
    getDB()
      .select({ id: adminAlertTable.id })
      .from(adminAlertTable)
      .leftJoin(apiKeyTable, subjectKeyJoin())
      .where(alertListCondition({
        ...filter,
        severity: target === ADMIN_ALERT_BULK_READ_TARGETS.ALL ? null : target,
        state: ADMIN_ALERT_LIST_STATES.UNREAD,
        viewerUserId: userId,
      })),
  );
}

// SQLite LIKE ignores the case of ASCII letters. The pattern comes from `containsLikePattern`.
function likeEscaped({ column, pattern }: { column: SQLWrapper; pattern: string }): SQL {
  return sql`${column} LIKE ${pattern} ESCAPE ${LIKE_ESCAPE_CHARACTER}`;
}

function sourceCondition(sourceKinds: AdminAlertListFilterDecision["sourceKinds"]): SQL | undefined {
  if (!sourceKinds) {
    return undefined;
  }

  return sourceKinds.isExcluded
    ? notInArray(adminAlertTable.kind, sourceKinds.kinds)
    : inArray(adminAlertTable.kind, sourceKinds.kinds);
}

// A comment of the alert. With a user id, a comment of the alert whose mentions hold that user.
function commentCondition({ mentionedUserId }: NonNullable<AdminAlertListFilterDecision["comments"]>): SQL {
  return exists(getDB()
    .select({ one: sql`1` })
    .from(adminAlertCommentTable)
    .where(and(
      eq(adminAlertCommentTable.alertId, adminAlertTable.id),
      mentionedUserId === null
        ? undefined
        : sql`${mentionedUserId} IN (SELECT value FROM json_each(${adminAlertCommentTable.mentionedUserIds}))`,
    )));
}

// A row matches when any one of these matches. A mention token holds a user id, not a name.
function searchCondition({ text, pattern, kinds }: NonNullable<AdminAlertListFilterDecision["search"]>): SQL | undefined {
  return or(
    eq(adminAlertTable.id, text),
    eq(adminAlertTable.subjectId, text),
    kinds.length > 0 ? inArray(adminAlertTable.kind, kinds) : undefined,
    // A null `details` gives no `json_each` rows. A number value matches as its text.
    sql`EXISTS (SELECT 1 FROM json_each(${adminAlertTable.details}) WHERE ${
      likeEscaped({ column: sql`value`, pattern })} OR ${likeEscaped({ column: sql`key`, pattern })})`,
    likeEscaped({ column: apiKeyTable.name, pattern }),
    and(
      eq(adminAlertTable.subjectType, ADMIN_ALERT_SUBJECT_TYPES.HEARTBEAT_CHECK),
      inArray(
        adminAlertTable.subjectId,
        getDB()
          .select({ id: heartbeatCheckTable.id })
          .from(heartbeatCheckTable)
          .where(likeEscaped({ column: heartbeatCheckTable.name, pattern })),
      ),
    ),
    exists(getDB()
      .select({ one: sql`1` })
      .from(adminAlertCommentTable)
      .where(and(
        eq(adminAlertCommentTable.alertId, adminAlertTable.id),
        likeEscaped({ column: adminAlertCommentTable.body, pattern }),
      ))),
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

function toListItem({ alert, subjectKeyName }: { alert: AdminAlert; subjectKeyName: string | null }): AdminAlertListItem {
  return {
    ...alert,
    title: selectAlertTitle(alert.kind),
    href: selectAlertHref({ subjectType: alert.subjectType, subjectId: alert.subjectId }),
    alertPath: selectAdminAlertPath(alert.id),
    alertUrl: selectAdminAlertUrl(alert.id),
    subjectKeyName,
  };
}

const MACHINE_SUBJECT_TYPES = [
  ADMIN_ALERT_SUBJECT_TYPES.INGEST_KEY,
  ADMIN_ALERT_SUBJECT_TYPES.HEARTBEAT_CHECK,
] as const;

interface ListAdminAlertsParams extends Omit<AdminAlertListFilterInput, "now"> {
  severity?: AdminAlertSeverity | null;
  teamId?: string | null;
  state: AdminAlertListState;
  /** The `nextCursor` of the page before. A cursor that does not decode starts at the top. */
  cursor?: string | null;
  /** The caller bounds it: `adminAlertListFilterFields` and `adminListAlertsQuerySchema`. */
  limit: number;
  /** The `lastSeen` window ends here. */
  now?: Date;
}

/** The list filters without the state, the team, and the cursor: a bulk read marks only unread rows. */
interface AdminAlertBulkReadParams extends Omit<AdminAlertListFilterInput, "viewerUserId" | "now"> {
  /** The severity to mark, or `all`. */
  target: AdminAlertBulkReadTarget;
  /** The caller. It is the reader, and the user that `mentions_me` means. */
  userId: string;
  now?: Date;
}

export interface AdminAlertMachine {
  subjectType: typeof MACHINE_SUBJECT_TYPES[number];
  subjectId: string;
  /** The key name or the check name. Null when the key or the check is gone. */
  name: string | null;
}

export interface AdminAlertListItem extends AdminAlert {
  title: string;
  /** The admin page of the subject, without a locale prefix. */
  href: string;
  /** The page of this alert, without a locale prefix. */
  alertPath: string;
  /** The absolute URL of the page of this alert, in the default locale. The copy link copies it. */
  alertUrl: string;
  /** The name of the ingest key of an external alert. Null for other subjects and for a deleted key. */
  subjectKeyName: string | null;
}

interface AdminAlertPage {
  alerts: AdminAlertListItem[];
  nextCursor: string | null;
}

interface AdminAlertUnreadCount {
  total: number;
  bySeverity: Record<AdminAlertSeverity, number>;
}
