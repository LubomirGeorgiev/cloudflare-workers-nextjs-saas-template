/// <reference types="@cloudflare/vitest-plugin/types" />

// The filters and the search of `listAdminAlerts` and `markAllAdminAlertsRead` against a real D1.
// Each test marks its rows with its own token, and each assertion narrows to those rows.

import { and, inArray, isNull, like } from "drizzle-orm";
import { describe, expect, test } from "vitest";

import { DAY_IN_MS } from "@/constants";
import { getDB } from "@/db";
import {
  adminAlertCommentTable,
  adminAlertTable,
  apiKeyTable,
  heartbeatCheckTable,
  userTable,
} from "@/db/schema";
import {
  ADMIN_ALERT_MACHINES_MAX,
  countAdminAlertsToMarkRead,
  listAdminAlertMachines,
  listAdminAlerts,
  markAllAdminAlertsRead,
} from "@/lib/admin-alerts/admin-alerts";
import {
  ADMIN_ALERT_KINDS,
  ADMIN_ALERT_SEVERITIES,
  ADMIN_ALERT_SOURCES,
  ADMIN_ALERT_SUBJECT_TYPES,
  isAdminAlertKind,
  type AdminAlertDetails,
  type AdminAlertKind,
} from "@/lib/admin-alerts/alert-kinds";
import {
  ADMIN_ALERT_COMMENT_FILTERS,
  ADMIN_ALERT_LAST_SEEN_WINDOWS,
  ADMIN_ALERT_SEARCH_MAX_LENGTH,
} from "@/lib/admin-alerts/alert-list-filter";
import {
  ADMIN_ALERT_BULK_READ_TARGETS,
  ADMIN_ALERT_LIST_MAX_LIMIT,
  ADMIN_ALERT_LIST_STATES,
} from "@/lib/admin-alerts/alert-rules";
import { D1_LIKE_PATTERN_MAX_BYTES } from "@/utils/escape-like";
import { mapInBatches } from "@/utils/map-in-batches";

const db = getDB();
// Whole seconds: the timestamp columns store seconds.
const NOW = new Date("2026-06-01T12:00:00.000Z");
const HOUR_IN_MS = DAY_IN_MS / 24;
const SEED_BATCH_SIZE = 50;
// The cap test seeds 1000 rows, which takes 4 s on an idle machine and over 15 s on a busy one.
const SEED_TEST_TIMEOUT_MS = 60_000;

const KINDS = Object.keys(ADMIN_ALERT_KINDS) as AdminAlertKind[];
const INTERNAL_KIND = kindWith({ source: ADMIN_ALERT_SOURCES.INTERNAL });
const EXTERNAL_KIND = kindWith({ source: ADMIN_ALERT_SOURCES.EXTERNAL });
const KEY_KIND = kindWith({ subjectType: ADMIN_ALERT_SUBJECT_TYPES.INGEST_KEY });
const CHECK_KIND = kindWith({ subjectType: ADMIN_ALERT_SUBJECT_TYPES.HEARTBEAT_CHECK });
const SEVERITY_KINDS = {
  ERROR: KINDS.find((kind) => ADMIN_ALERT_KINDS[kind].severity === ADMIN_ALERT_SEVERITIES.ERROR),
  WARNING: KINDS.find((kind) => ADMIN_ALERT_KINDS[kind].severity === ADMIN_ALERT_SEVERITIES.WARNING),
};
// A stored kind that a later deploy removed. `selectAdminAlertKindSource` counts it as internal.
const REMOVED_KIND = "kind_removed_by_a_deploy" as AdminAlertKind;

let seq = 0;
function uid(prefix: string): string {
  seq += 1;
  return `${prefix}${Date.now().toString(36)}${seq}`;
}

function kindWith(match: Partial<{ source: string; subjectType: string }>): AdminAlertKind {
  const kind = KINDS.find((candidate) => Object.entries(match)
    .every(([field, value]) => ADMIN_ALERT_KINDS[candidate][field as keyof typeof match] === value));

  if (!kind) {
    throw new Error(`No kind matches ${JSON.stringify(match)}`);
  }

  return kind;
}

/** Written straight to D1, so each test sets `lastSeenAt` and `details` exactly. */
async function seedAlert({
  kind,
  subjectId = uid("subj_"),
  details = null,
  lastSeenAt = NOW,
}: {
  kind: AdminAlertKind;
  subjectId?: string;
  details?: AdminAlertDetails | null;
  lastSeenAt?: Date;
}): Promise<string> {
  const definition = isAdminAlertKind(kind) ? ADMIN_ALERT_KINDS[kind] : null;
  const [row] = await db
    .insert(adminAlertTable)
    .values({
      kind,
      severity: definition?.severity ?? ADMIN_ALERT_SEVERITIES.WARNING,
      dedupeKey: uid("dedupe_"),
      subjectType: definition?.subjectType ?? ADMIN_ALERT_SUBJECT_TYPES.SYSTEM,
      subjectId,
      count: 1,
      firstSeenAt: lastSeenAt,
      lastSeenAt,
      details,
    })
    .returning({ id: adminAlertTable.id });

  if (!row) {
    throw new Error("seed alert was not stored");
  }

  return row.id;
}

async function seedUser(): Promise<string> {
  const id = uid("usr_");
  await db.insert(userTable).values({ id, email: `${id}@example.com`, emailVerified: new Date() });

  return id;
}

async function seedComment({
  alertId,
  body,
  mentionedUserIds = [],
}: {
  alertId: string;
  body: string;
  mentionedUserIds?: string[];
}): Promise<void> {
  await db.insert(adminAlertCommentTable).values({ alertId, userId: await seedUser(), body, mentionedUserIds });
}

async function seedKey(name: string): Promise<string> {
  const [row] = await db
    .insert(apiKeyTable)
    .values({
      userId: await seedUser(),
      name,
      keyHash: uid("hash"),
      keyPrefix: "test",
      last4: "abcd",
      scopes: [],
    })
    .returning({ id: apiKeyTable.id });

  return row?.id ?? "";
}

async function seedCheck(name: string): Promise<string> {
  const [row] = await db
    .insert(heartbeatCheckTable)
    .values({ name, intervalSeconds: 3600, graceSeconds: 600, apiKeyId: uid("akey_") })
    .returning({ id: heartbeatCheckTable.id });

  return row?.id ?? "";
}

type ListFilter = Omit<Parameters<typeof listAdminAlerts>[0], "state" | "limit" | "viewerUserId"> & {
  state?: Parameters<typeof listAdminAlerts>[0]["state"];
  viewerUserId?: string;
};

/** The ids of one full page of the list, in list order. */
async function listIds(filter: ListFilter): Promise<string[]> {
  const page = await listAdminAlerts({
    viewerUserId: "usr_nobody",
    state: ADMIN_ALERT_LIST_STATES.ALL,
    limit: ADMIN_ALERT_LIST_MAX_LIMIT,
    now: NOW,
    ...filter,
  });

  return page.alerts.map((alert) => alert.id);
}

describe("listAdminAlerts filters", () => {
  test("source keeps the kinds of the registry source, and a removed kind counts as internal", async () => {
    const run = uid("run");
    const internalId = await seedAlert({ kind: INTERNAL_KIND, details: { run } });
    const externalId = await seedAlert({ kind: EXTERNAL_KIND, details: { run } });
    const removedId = await seedAlert({ kind: REMOVED_KIND, details: { run } });

    expect(await listIds({ q: run, source: ADMIN_ALERT_SOURCES.EXTERNAL })).toEqual([externalId]);
    expect((await listIds({ q: run, source: ADMIN_ALERT_SOURCES.INTERNAL })).toSorted())
      .toEqual([internalId, removedId].toSorted());
  });

  test("kind keeps one kind, and a kind of another source gives an empty list", async () => {
    const run = uid("run");
    const internalId = await seedAlert({ kind: INTERNAL_KIND, details: { run } });
    await seedAlert({ kind: EXTERNAL_KIND, details: { run } });

    expect(await listIds({ q: run, kind: INTERNAL_KIND })).toEqual([internalId]);
    expect(await listIds({ q: run, kind: INTERNAL_KIND, source: ADMIN_ALERT_SOURCES.EXTERNAL })).toEqual([]);
  });

  test("subjectId keeps the alerts of one subject", async () => {
    const subjectId = uid("akey_");
    const first = await seedAlert({ kind: KEY_KIND, subjectId, lastSeenAt: new Date(NOW.getTime() - HOUR_IN_MS) });
    const second = await seedAlert({ kind: KEY_KIND, subjectId });
    await seedAlert({ kind: KEY_KIND });

    expect(await listIds({ subjectId })).toEqual([second, first]);
  });

  test("comments keeps the alerts with a comment, or with a mention of the viewer", async () => {
    const run = uid("run");
    const viewer = await seedUser();
    const silentId = await seedAlert({ kind: INTERNAL_KIND, details: { run } });
    const commentedId = await seedAlert({ kind: INTERNAL_KIND, details: { run } });
    const mentionedId = await seedAlert({ kind: INTERNAL_KIND, details: { run } });
    await seedComment({ alertId: commentedId, body: "Looking at it.", mentionedUserIds: [await seedUser()] });
    await seedComment({ alertId: mentionedId, body: `@[${viewer}] please check`, mentionedUserIds: [viewer] });

    expect((await listIds({ q: run, comments: ADMIN_ALERT_COMMENT_FILTERS.HAS })).toSorted())
      .toEqual([commentedId, mentionedId].toSorted());
    expect(await listIds({ q: run, comments: ADMIN_ALERT_COMMENT_FILTERS.MENTIONS_ME, viewerUserId: viewer }))
      .toEqual([mentionedId]);
    expect(await listIds({ q: run, comments: ADMIN_ALERT_COMMENT_FILTERS.MENTIONS_ME, viewerUserId: await seedUser() }))
      .toEqual([]);
    expect(await listIds({ q: run, comments: ADMIN_ALERT_COMMENT_FILTERS.ANY })).toContain(silentId);
  });

  test("lastSeen keeps the alerts inside the window", async () => {
    const run = uid("run");
    const hourAgo = await seedAlert({ kind: INTERNAL_KIND, details: { run }, lastSeenAt: new Date(NOW.getTime() - HOUR_IN_MS) });
    const daysAgo = await seedAlert({ kind: INTERNAL_KIND, details: { run }, lastSeenAt: new Date(NOW.getTime() - 3 * DAY_IN_MS) });
    const weeksAgo = await seedAlert({ kind: INTERNAL_KIND, details: { run }, lastSeenAt: new Date(NOW.getTime() - 10 * DAY_IN_MS) });
    const monthsAgo = await seedAlert({ kind: INTERNAL_KIND, details: { run }, lastSeenAt: new Date(NOW.getTime() - 40 * DAY_IN_MS) });

    expect(await listIds({ q: run, lastSeen: ADMIN_ALERT_LAST_SEEN_WINDOWS.DAY })).toEqual([hourAgo]);
    expect(await listIds({ q: run, lastSeen: ADMIN_ALERT_LAST_SEEN_WINDOWS.WEEK })).toEqual([hourAgo, daysAgo]);
    expect(await listIds({ q: run, lastSeen: ADMIN_ALERT_LAST_SEEN_WINDOWS.MONTH })).toEqual([hourAgo, daysAgo, weeksAgo]);
    expect(await listIds({ q: run })).toEqual([hourAgo, daysAgo, weeksAgo, monthsAgo]);
  });

  test("the filters combine with AND", async () => {
    const run = uid("run");
    const matchId = await seedAlert({ kind: EXTERNAL_KIND, details: { run } });
    await seedComment({ alertId: matchId, body: "Seen." });
    const oldId = await seedAlert({ kind: EXTERNAL_KIND, details: { run }, lastSeenAt: new Date(NOW.getTime() - 10 * DAY_IN_MS) });
    await seedComment({ alertId: oldId, body: "Seen." });
    const internalId = await seedAlert({ kind: INTERNAL_KIND, details: { run } });
    await seedComment({ alertId: internalId, body: "Seen." });
    await seedAlert({ kind: EXTERNAL_KIND, details: { run } });

    expect(await listIds({
      q: run,
      source: ADMIN_ALERT_SOURCES.EXTERNAL,
      comments: ADMIN_ALERT_COMMENT_FILTERS.HAS,
      lastSeen: ADMIN_ALERT_LAST_SEEN_WINDOWS.DAY,
    })).toEqual([matchId]);
  });

  test("the cursor walks only the filtered rows", async () => {
    const run = uid("run");
    const ids: string[] = [];
    for (const hours of [1, 2, 3]) {
      ids.push(await seedAlert({ kind: INTERNAL_KIND, details: { run }, lastSeenAt: new Date(NOW.getTime() - hours * HOUR_IN_MS) }));
    }
    await seedAlert({ kind: EXTERNAL_KIND, details: { run } });

    const walked: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await listAdminAlerts({
        viewerUserId: "usr_nobody",
        state: ADMIN_ALERT_LIST_STATES.ALL,
        limit: 1,
        now: NOW,
        q: run,
        kind: INTERNAL_KIND,
        cursor,
      });
      walked.push(...page.alerts.map((alert) => alert.id));
      cursor = page.nextCursor;
    } while (cursor);

    expect(walked).toEqual(ids);
  });
});

type BulkReadFilter = Partial<Parameters<typeof markAllAdminAlertsRead>[0]>;

/** Counts the preview, marks the rows read, and checks that both are the same number. */
async function markMatchingRead(filter: BulkReadFilter): Promise<number> {
  const params = {
    target: ADMIN_ALERT_BULK_READ_TARGETS.ALL,
    userId: "usr_nobody",
    now: NOW,
    ...filter,
  };
  const preview = await countAdminAlertsToMarkRead(params);
  const markedCount = await markAllAdminAlertsRead(params);

  expect(markedCount).toBe(preview);
  return markedCount;
}

async function unreadAmong(ids: string[]): Promise<string[]> {
  const rows = await db
    .select({ id: adminAlertTable.id })
    .from(adminAlertTable)
    .where(and(inArray(adminAlertTable.id, ids), isNull(adminAlertTable.readAt)));

  return rows.map((row) => row.id).toSorted();
}

describe("markAllAdminAlertsRead filters", () => {
  test("source marks only the unread alerts of that source, and a repeat marks none", async () => {
    const run = uid("run");
    const reader = await seedUser();
    const internalId = await seedAlert({ kind: INTERNAL_KIND, details: { run } });
    const externalId = await seedAlert({ kind: EXTERNAL_KIND, details: { run } });

    expect(await markMatchingRead({ q: run, source: ADMIN_ALERT_SOURCES.EXTERNAL, userId: reader })).toBe(1);
    expect(await unreadAmong([internalId, externalId])).toEqual([internalId]);
    expect(await markMatchingRead({ q: run, source: ADMIN_ALERT_SOURCES.EXTERNAL })).toBe(0);

    const [row] = await db
      .select({ readAt: adminAlertTable.readAt, readByUserId: adminAlertTable.readByUserId })
      .from(adminAlertTable)
      .where(inArray(adminAlertTable.id, [externalId]));
    expect(row).toEqual({ readAt: NOW, readByUserId: reader });
  });

  test.runIf(SEVERITY_KINDS.ERROR && SEVERITY_KINDS.WARNING)("the target marks only one severity", async () => {
    const run = uid("run");
    const errorId = await seedAlert({ kind: SEVERITY_KINDS.ERROR as AdminAlertKind, details: { run } });
    const warningId = await seedAlert({ kind: SEVERITY_KINDS.WARNING as AdminAlertKind, details: { run } });

    expect(await markMatchingRead({ q: run, target: ADMIN_ALERT_SEVERITIES.WARNING })).toBe(1);
    expect(await unreadAmong([errorId, warningId])).toEqual([errorId]);
  });

  test("kind marks only one kind", async () => {
    const run = uid("run");
    const internalId = await seedAlert({ kind: INTERNAL_KIND, details: { run } });
    const externalId = await seedAlert({ kind: EXTERNAL_KIND, details: { run } });

    expect(await markMatchingRead({ q: run, kind: INTERNAL_KIND })).toBe(1);
    expect(await unreadAmong([internalId, externalId])).toEqual([externalId]);
  });

  test("subjectId marks only the alerts of one subject", async () => {
    const subjectId = uid("akey_");
    const first = await seedAlert({ kind: KEY_KIND, subjectId });
    const second = await seedAlert({ kind: KEY_KIND, subjectId });
    const otherId = await seedAlert({ kind: KEY_KIND });

    expect(await markMatchingRead({ subjectId })).toBe(2);
    expect(await unreadAmong([first, second, otherId])).toEqual([otherId]);
  });

  test("comments marks the alerts with a mention of the caller, or with any comment", async () => {
    const run = uid("run");
    const viewer = await seedUser();
    const silentId = await seedAlert({ kind: INTERNAL_KIND, details: { run } });
    const commentedId = await seedAlert({ kind: INTERNAL_KIND, details: { run } });
    const mentionedId = await seedAlert({ kind: INTERNAL_KIND, details: { run } });
    await seedComment({ alertId: commentedId, body: "Looking at it.", mentionedUserIds: [await seedUser()] });
    await seedComment({ alertId: mentionedId, body: `@[${viewer}] please check`, mentionedUserIds: [viewer] });

    expect(await markMatchingRead({ q: run, comments: ADMIN_ALERT_COMMENT_FILTERS.MENTIONS_ME, userId: viewer })).toBe(1);
    expect(await unreadAmong([silentId, commentedId, mentionedId])).toEqual([silentId, commentedId].toSorted());

    expect(await markMatchingRead({ q: run, comments: ADMIN_ALERT_COMMENT_FILTERS.HAS })).toBe(1);
    expect(await unreadAmong([silentId, commentedId, mentionedId])).toEqual([silentId]);
  });

  test("lastSeen marks only the alerts inside the window", async () => {
    const run = uid("run");
    const hourAgo = await seedAlert({ kind: INTERNAL_KIND, details: { run }, lastSeenAt: new Date(NOW.getTime() - HOUR_IN_MS) });
    const daysAgo = await seedAlert({ kind: INTERNAL_KIND, details: { run }, lastSeenAt: new Date(NOW.getTime() - 3 * DAY_IN_MS) });

    expect(await markMatchingRead({ q: run, lastSeen: ADMIN_ALERT_LAST_SEEN_WINDOWS.DAY })).toBe(1);
    expect(await unreadAmong([hourAgo, daysAgo])).toEqual([daysAgo]);
  });

  // The key name comes from a join, so this covers the subquery of the update.
  test("q marks the alerts that the search matches, also by the ingest key name", async () => {
    const host = uid("nas-");
    const hostId = await seedAlert({ kind: EXTERNAL_KIND, details: { host } });
    const keyName = uid("key-");
    const keyAlertId = await seedAlert({ kind: KEY_KIND, subjectId: await seedKey(keyName) });
    const otherId = await seedAlert({ kind: EXTERNAL_KIND, details: { host: uid("nas-") } });

    expect(await markMatchingRead({ q: host.toUpperCase() })).toBe(1);
    expect(await markMatchingRead({ q: keyName })).toBe(1);
    expect(await unreadAmong([hostId, keyAlertId, otherId])).toEqual([otherId]);
  });

  test("the filters combine with AND, as in the list", async () => {
    const run = uid("run");
    const matchId = await seedAlert({ kind: EXTERNAL_KIND, details: { run } });
    await seedComment({ alertId: matchId, body: "Seen." });
    const oldId = await seedAlert({ kind: EXTERNAL_KIND, details: { run }, lastSeenAt: new Date(NOW.getTime() - 10 * DAY_IN_MS) });
    await seedComment({ alertId: oldId, body: "Seen." });
    const internalId = await seedAlert({ kind: INTERNAL_KIND, details: { run } });
    const uncommentedId = await seedAlert({ kind: EXTERNAL_KIND, details: { run } });
    const filter = {
      q: run,
      source: ADMIN_ALERT_SOURCES.EXTERNAL,
      comments: ADMIN_ALERT_COMMENT_FILTERS.HAS,
      lastSeen: ADMIN_ALERT_LAST_SEEN_WINDOWS.DAY,
    };

    expect(await listIds({ ...filter, state: ADMIN_ALERT_LIST_STATES.UNREAD })).toEqual([matchId]);
    expect(await markMatchingRead(filter)).toBe(1);
    expect(await unreadAmong([matchId, oldId, internalId, uncommentedId]))
      .toEqual([oldId, internalId, uncommentedId].toSorted());
  });
});

describe("listAdminAlerts search", () => {
  test("matches an alert id exactly", async () => {
    const alertId = await seedAlert({ kind: INTERNAL_KIND });

    expect(await listIds({ q: alertId })).toEqual([alertId]);
    expect(await listIds({ q: alertId.slice(0, -1) })).not.toContain(alertId);
  });

  test("matches a subject id exactly", async () => {
    const subjectId = uid("team_");
    const alertId = await seedAlert({ kind: INTERNAL_KIND, subjectId });

    expect(await listIds({ q: subjectId })).toEqual([alertId]);
  });

  test("matches a details value and a details name, in any case", async () => {
    const host = uid("nas-");
    const valueId = await seedAlert({ kind: EXTERNAL_KIND, details: { host, code: "backup.failed" } });
    const name = uid("probe");
    const nameId = await seedAlert({ kind: EXTERNAL_KIND, details: { [name]: 1 } });

    expect(await listIds({ q: host.toUpperCase() })).toEqual([valueId]);
    expect(await listIds({ q: host.slice(2) })).toEqual([valueId]);
    expect(await listIds({ q: name })).toEqual([nameId]);
  });

  test("matches the ingest key name and the heartbeat check name", async () => {
    const keyName = uid("key-");
    const keyId = await seedKey(keyName);
    const keyAlertId = await seedAlert({ kind: KEY_KIND, subjectId: keyId });
    const checkName = uid("chk-");
    const checkId = await seedCheck(checkName);
    const checkAlertId = await seedAlert({ kind: CHECK_KIND, subjectId: checkId });

    expect(await listIds({ q: keyName.toUpperCase() })).toEqual([keyAlertId]);
    expect(await listIds({ q: checkName })).toEqual([checkAlertId]);
  });

  test("matches the words of a kind title", async () => {
    const subjectId = uid("subj_");
    const titledId = await seedAlert({ kind: INTERNAL_KIND, subjectId });
    const otherKind = KINDS.find((kind) => kind !== INTERNAL_KIND
      && !ADMIN_ALERT_KINDS[kind].title.toLowerCase().includes(ADMIN_ALERT_KINDS[INTERNAL_KIND].title.toLowerCase()));
    if (otherKind) {
      await seedAlert({ kind: otherKind, subjectId });
    }

    expect(await listIds({ subjectId, q: ADMIN_ALERT_KINDS[INTERNAL_KIND].title.toUpperCase() })).toEqual([titledId]);
  });

  test("matches a comment body, but not the name of a mentioned user", async () => {
    const word = uid("rebooted");
    const alertId = await seedAlert({ kind: INTERNAL_KIND });
    await seedComment({ alertId, body: `I ${word} the host.` });

    expect(await listIds({ q: word })).toEqual([alertId]);
  });

  test("treats LIKE wildcards in q as plain text", async () => {
    const token = uid("");
    const literalId = await seedAlert({ kind: EXTERNAL_KIND, details: { host: `nas_01-${token}` } });
    const lookalikeId = await seedAlert({ kind: EXTERNAL_KIND, details: { host: `nasX01-${token}` } });

    expect(await listIds({ q: `nas_01-${token}` })).toEqual([literalId]);
    const percent = await listIds({ q: "%" });
    expect(percent).not.toContain(literalId);
    expect(percent).not.toContain(lookalikeId);
  });

  // D1 refuses a LIKE pattern over `D1_LIKE_PATTERN_MAX_BYTES`, so a long q once failed the query.
  test("runs a q of the maximum length, and matches the text by its start", async () => {
    const token = uid("long");
    const text = token.padEnd(ADMIN_ALERT_SEARCH_MAX_LENGTH, "x");
    const alertId = await seedAlert({ kind: INTERNAL_KIND });
    await seedComment({ alertId, body: `${text.slice(0, D1_LIKE_PATTERN_MAX_BYTES)} and more` });

    expect(await listIds({ q: text })).toEqual([alertId]);
    expect(await listIds({ q: "%".repeat(ADMIN_ALERT_SEARCH_MAX_LENGTH) })).not.toContain(alertId);
  });

  test("treats a blank q as no search", async () => {
    const subjectId = uid("subj_");
    const alertId = await seedAlert({ kind: INTERNAL_KIND, subjectId });

    expect(await listIds({ subjectId, q: "   " })).toEqual([alertId]);
  });
});

describe("listAdminAlertMachines", () => {
  test("lists the keys and checks that are alert subjects, also when they are gone", async () => {
    const keyName = uid("key-");
    const keyId = await seedKey(keyName);
    await seedAlert({ kind: KEY_KIND, subjectId: keyId });
    await seedAlert({ kind: KEY_KIND, subjectId: keyId });
    const checkName = uid("chk-");
    const checkId = await seedCheck(checkName);
    await seedAlert({ kind: CHECK_KIND, subjectId: checkId });
    const goneKeyId = uid("akey_");
    await seedAlert({ kind: KEY_KIND, subjectId: goneKeyId });
    const teamSubjectId = uid("team_");
    await seedAlert({ kind: INTERNAL_KIND, subjectId: teamSubjectId });

    const machines = await listAdminAlertMachines();

    expect(machines).toContainEqual({ subjectType: ADMIN_ALERT_SUBJECT_TYPES.INGEST_KEY, subjectId: keyId, name: keyName });
    expect(machines).toContainEqual({ subjectType: ADMIN_ALERT_SUBJECT_TYPES.HEARTBEAT_CHECK, subjectId: checkId, name: checkName });
    expect(machines).toContainEqual({ subjectType: ADMIN_ALERT_SUBJECT_TYPES.INGEST_KEY, subjectId: goneKeyId, name: null });
    expect(machines.map((machine) => machine.subjectId)).not.toContain(teamSubjectId);
    expect(machines.filter((machine) => machine.subjectId === keyId)).toHaveLength(1);
  });

  // The old order put every heartbeat check first, so gone checks filled the cap and no key was left.
  test("sorts both types by name with the gone ones last, so the cap keeps the named ones", async () => {
    const keyName = uid("key-");
    const keyId = await seedKey(keyName);
    await seedAlert({ kind: KEY_KIND, subjectId: keyId });
    const checkName = uid("chk-");
    const checkId = await seedCheck(checkName);
    await seedAlert({ kind: CHECK_KIND, subjectId: checkId });
    const goneCheckPrefix = uid("hbc_gone_");

    try {
      await mapInBatches({
        items: Array.from({ length: ADMIN_ALERT_MACHINES_MAX }, (_, index) => `${goneCheckPrefix}_${index}`),
        batchSize: SEED_BATCH_SIZE,
        fn: (subjectId) => seedAlert({ kind: CHECK_KIND, subjectId }),
      });

      const machines = await listAdminAlertMachines();
      const names = machines.map((machine) => machine.name);
      const firstGone = names.indexOf(null);
      const namedPart = names.slice(0, firstGone) as string[];

      expect(machines).toHaveLength(ADMIN_ALERT_MACHINES_MAX);
      expect(machines).toContainEqual({ subjectType: ADMIN_ALERT_SUBJECT_TYPES.INGEST_KEY, subjectId: keyId, name: keyName });
      expect(machines).toContainEqual({ subjectType: ADMIN_ALERT_SUBJECT_TYPES.HEARTBEAT_CHECK, subjectId: checkId, name: checkName });
      expect(names.slice(firstGone).every((name) => name === null)).toBe(true);
      expect(namedPart).toEqual(namedPart.toSorted());
    } finally {
      await db.delete(adminAlertTable).where(like(adminAlertTable.subjectId, `${goneCheckPrefix}%`));
    }
  }, SEED_TEST_TIMEOUT_MS);
});
