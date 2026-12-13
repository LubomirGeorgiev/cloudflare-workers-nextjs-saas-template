import { ADMIN_ALERT_COMMENT_BODY_MAX_LENGTH } from "@/constants";
import { ADMIN_ALERT_COMMENT_MENTIONS_MAX } from "@/lib/admin-alerts/alert-comment-rules";
import { formatMentionToken, parseMentionedUserIds } from "@/lib/admin-alerts/alert-mentions";

// The composer opens the admin list while the caret is in an `@query`. A name can hold spaces, so
// the query can too, up to this length. A list with no match closes, so plain text does not keep it open.
const MENTION_QUERY_MAX_LENGTH = 40;
const MENTION_OPTIONS_MAX = 8;
const MENTION_TRIGGER = "@";
// A token is `@[id]`, so an `@` that a `[` follows is a token and not a query.
const TOKEN_OPEN = "[";

/**
 * The `@query` that ends at the caret, or null. The `@` must start the text or follow a space,
 * so an email address does not open the list.
 */
export function findMentionQuery({ value, caret }: { value: string; caret: number }): MentionQuery | null {
  const before = value.slice(0, caret);
  const start = before.lastIndexOf(MENTION_TRIGGER);

  if (start === -1) {
    return null;
  }

  const query = before.slice(start + MENTION_TRIGGER.length);
  const charBefore = start === 0 ? "" : before[start - 1];

  if (charBefore !== "" && !/\s/.test(charBefore)) {
    return null;
  }

  if (query.length > MENTION_QUERY_MAX_LENGTH || query.startsWith(TOKEN_OPEN) || query.startsWith(" ")
    || /[\n\r\]]/.test(query)) {
    return null;
  }

  return { start, query };
}

/** Puts the token of `userId` in place of the `@query`. The caret goes after one space behind it. */
export function insertMentionToken({
  value,
  mentionQuery,
  caret,
  userId,
}: {
  value: string;
  mentionQuery: MentionQuery;
  caret: number;
  userId: string;
}): { value: string; caret: number } {
  const token = formatMentionToken(userId);
  const after = value.slice(caret);
  const space = /^\s/.test(after) ? "" : " ";

  return {
    value: `${value.slice(0, mentionQuery.start)}${token}${space}${after}`,
    caret: mentionQuery.start + token.length + 1,
  };
}

/** The admins whose name or email holds the query, at most `MENTION_OPTIONS_MAX`. */
export function filterMentionOptions<Option extends { name: string; email: string | null }>({
  options,
  query,
}: {
  options: readonly Option[];
  query: string;
}): Option[] {
  const needle = query.trim().toLowerCase();

  return options
    .filter(({ name, email }) =>
      needle.length === 0
      || name.toLowerCase().includes(needle)
      || (email?.toLowerCase().includes(needle) ?? false))
    .slice(0, MENTION_OPTIONS_MAX);
}

/**
 * The counters of a draft and whether it can be sent. The length is of the trimmed text, as the
 * schema trims it. The server checks both limits again.
 */
export function selectCommentDraft(body: string): CommentDraft {
  const length = body.trim().length;
  const mentionCount = parseMentionedUserIds(body).length;
  const isOverLength = length > ADMIN_ALERT_COMMENT_BODY_MAX_LENGTH;
  const isOverMentions = mentionCount > ADMIN_ALERT_COMMENT_MENTIONS_MAX;

  return { length, mentionCount, isOverLength, isOverMentions, isSendable: length > 0 && !isOverLength && !isOverMentions };
}

/**
 * What a key does in the composer. While the list has options, the arrows move, Enter or Tab
 * chooses, and Escape closes it. Ctrl+Enter or Cmd+Enter sends. Null leaves the key to the textarea.
 */
export function selectComposerKeyAction({
  key,
  hasOptions,
  isModified,
}: {
  key: string;
  hasOptions: boolean;
  isModified: boolean;
}): ComposerKeyAction | null {
  if (key === "Enter" && isModified) {
    return "submit";
  }

  return hasOptions ? LIST_KEY_ACTIONS[key] ?? null : null;
}

const LIST_KEY_ACTIONS: Partial<Record<string, ComposerKeyAction>> = {
  ArrowDown: "next",
  ArrowUp: "previous",
  Enter: "choose",
  Tab: "choose",
  Escape: "close",
};

export type ComposerKeyAction = "next" | "previous" | "choose" | "close" | "submit";

export interface CommentDraft {
  length: number;
  mentionCount: number;
  isOverLength: boolean;
  isOverMentions: boolean;
  isSendable: boolean;
}

export interface MentionQuery {
  /** The index of the `@`. */
  start: number;
  /** The text after the `@`, up to the caret. */
  query: string;
}
