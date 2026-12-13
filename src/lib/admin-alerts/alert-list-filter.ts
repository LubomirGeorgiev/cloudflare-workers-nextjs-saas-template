import { DAY_IN_MS, SEARCH_QUERY_MAX_LENGTH } from "@/constants";
import {
  ADMIN_ALERT_KINDS,
  selectAdminAlertKindSource,
  type AdminAlertKind,
  type AdminAlertSource,
} from "@/lib/admin-alerts/alert-kinds";
import { containsLikePattern } from "@/utils/escape-like";

// The filter rules of the alert list. `listAdminAlerts` turns the decisions into SQL. The browser
// imports this module for the filter choices, so it stays free of server code.

export const ADMIN_ALERT_SEARCH_MAX_LENGTH = SEARCH_QUERY_MAX_LENGTH;

/** `any` is the same as no filter. `mentions_me` needs the user id of the viewer. */
export const ADMIN_ALERT_COMMENT_FILTERS = {
  ANY: "any",
  HAS: "has",
  MENTIONS_ME: "mentions_me",
} as const;

/** Fixed windows only. No value means any time. */
export const ADMIN_ALERT_LAST_SEEN_WINDOWS = {
  DAY: "24h",
  WEEK: "7d",
  MONTH: "30d",
} as const;

const LAST_SEEN_WINDOW_MS = {
  "24h": DAY_IN_MS,
  "7d": 7 * DAY_IN_MS,
  "30d": 30 * DAY_IN_MS,
} as const satisfies Record<AdminAlertLastSeenWindow, number>;

const KINDS = Object.keys(ADMIN_ALERT_KINDS) as AdminAlertKind[];
const SEARCH_WORD_SEPARATOR = /\s+/;
const KIND_TITLE_WORDS = Object.fromEntries(
  KINDS.map((kind) => [kind, splitSearchWords(ADMIN_ALERT_KINDS[kind].title)]),
) as Record<AdminAlertKind, string[]>;

/** Turns the filter input into the decisions that the SQL builder needs. */
export function selectAlertListFilter({
  source,
  kind,
  subjectId,
  comments,
  lastSeen,
  q,
  viewerUserId,
  now,
}: AdminAlertListFilterInput): AdminAlertListFilterDecision {
  const searchText = selectAlertSearchText(q);

  return {
    sourceKinds: source ? selectSourceKinds(source) : null,
    kind: kind ?? null,
    subjectId: subjectId ?? null,
    comments: selectCommentFilter({ comments, viewerUserId }),
    lastSeenAfter: lastSeen ? selectLastSeenCutoff({ window: lastSeen, now }) : null,
    search: searchText === null
      ? null
      : { text: searchText, pattern: containsLikePattern(searchText), kinds: selectKindsMatchingText(searchText) },
  };
}

/**
 * The kinds of one source, as a SQL `IN` or `NOT IN` list. A stored kind that the registry no
 * longer has counts as internal (`selectAdminAlertKindSource`), so internal is "not external".
 */
export function selectSourceKinds(source: AdminAlertSource): AdminAlertSourceKinds {
  // No kind has an empty name, so this is the source of a kind that the registry does not have.
  const fallbackSource = selectAdminAlertKindSource("");

  if (source === fallbackSource) {
    return { isExcluded: true, kinds: KINDS.filter((kind) => ADMIN_ALERT_KINDS[kind].source !== source) };
  }

  return { isExcluded: false, kinds: KINDS.filter((kind) => ADMIN_ALERT_KINDS[kind].source === source) };
}

/**
 * The kinds whose title has a word that starts with each word of the text, without regard to case.
 * A match inside a title word would let a short text such as "ert" add whole kinds.
 */
export function selectKindsMatchingText(text: string): AdminAlertKind[] {
  const words = splitSearchWords(text);

  if (words.length === 0) {
    return [];
  }

  return KINDS.filter((kind) => words.every((word) => {
    return KIND_TITLE_WORDS[kind].some((titleWord) => titleWord.startsWith(word));
  }));
}

/** The oldest `lastSeenAt` that the window keeps. */
export function selectLastSeenCutoff({ window, now }: { window: AdminAlertLastSeenWindow; now: Date }): Date {
  return new Date(now.getTime() - LAST_SEEN_WINDOW_MS[window]);
}

/** The trimmed search text, or null for no search. The page reads `q` without the API schema. */
export function selectAlertSearchText(q: string | null | undefined): string | null {
  const text = (q ?? "").trim().slice(0, ADMIN_ALERT_SEARCH_MAX_LENGTH).trim();

  return text === "" ? null : text;
}

/** True when a filter other than state and severity narrows the list. */
export function hasNarrowingAlertFilter(input: Omit<AdminAlertListFilterInput, "viewerUserId" | "now">): boolean {
  return Boolean(
    input.source
    || input.kind
    || input.subjectId
    || (input.comments && input.comments !== ADMIN_ALERT_COMMENT_FILTERS.ANY)
    || input.lastSeen
    || selectAlertSearchText(input.q) !== null,
  );
}

function splitSearchWords(text: string): string[] {
  return text.toLowerCase().split(SEARCH_WORD_SEPARATOR).filter(Boolean);
}

function selectCommentFilter({
  comments,
  viewerUserId,
}: {
  comments: AdminAlertCommentFilter | null | undefined;
  viewerUserId: string;
}): AdminAlertCommentDecision | null {
  if (comments === ADMIN_ALERT_COMMENT_FILTERS.HAS) {
    return { mentionedUserId: null };
  }

  if (comments === ADMIN_ALERT_COMMENT_FILTERS.MENTIONS_ME) {
    return { mentionedUserId: viewerUserId };
  }

  return null;
}

type AdminAlertCommentFilter = typeof ADMIN_ALERT_COMMENT_FILTERS[keyof typeof ADMIN_ALERT_COMMENT_FILTERS];
type AdminAlertLastSeenWindow =
  typeof ADMIN_ALERT_LAST_SEEN_WINDOWS[keyof typeof ADMIN_ALERT_LAST_SEEN_WINDOWS];

export interface AdminAlertListFilterInput {
  source?: AdminAlertSource | null;
  kind?: AdminAlertKind | null;
  subjectId?: string | null;
  comments?: AdminAlertCommentFilter | null;
  lastSeen?: AdminAlertLastSeenWindow | null;
  q?: string | null;
  /** The user that "mentions me" means: the admin on the page, or the user of the API principal. */
  viewerUserId: string;
  now: Date;
}

interface AdminAlertSourceKinds {
  /** True: `kind NOT IN kinds`. False: `kind IN kinds`. */
  isExcluded: boolean;
  kinds: AdminAlertKind[];
}

interface AdminAlertCommentDecision {
  /** Null: the alert has any comment. Otherwise a comment of the alert mentions this user. */
  mentionedUserId: string | null;
}

export interface AdminAlertListFilterDecision {
  sourceKinds: AdminAlertSourceKinds | null;
  kind: AdminAlertKind | null;
  subjectId: string | null;
  comments: AdminAlertCommentDecision | null;
  lastSeenAfter: Date | null;
  search: {
    text: string;
    /** The text as an escaped `%text%` LIKE pattern, cut to the D1 limit by `containsLikePattern`. */
    pattern: string;
    /** The kinds whose title matches the text. */
    kinds: AdminAlertKind[];
  } | null;
}
