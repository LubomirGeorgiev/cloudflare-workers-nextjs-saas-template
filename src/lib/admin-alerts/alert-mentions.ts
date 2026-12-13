import { ID_MAX_LENGTH } from "@/constants";

// A mention is the token `@[<userId>]` in the body of an alert comment. The token holds the user
// id, so a rename changes no comment. The server and the client composer both use this module.

const MENTION_TOKEN_PREFIX = "@[";
const MENTION_TOKEN_SUFFIX = "]";
// The characters of a user id: a prefix and base64url (`createRandomId`).
const MENTION_TOKEN_PATTERN = new RegExp(`@\\[([A-Za-z0-9_-]{1,${ID_MAX_LENGTH}})\\]`, "g");

/** The text of a token whose user is not a live admin now. */
const FORMER_ADMIN_MENTION_TEXT = "@former admin";

/** The token that mentions one user. */
export function formatMentionToken(userId: string): string {
  return `${MENTION_TOKEN_PREFIX}${userId}${MENTION_TOKEN_SUFFIX}`;
}

/** The user ids of the tokens in a body, in order, without repeats. */
export function parseMentionedUserIds(body: string): string[] {
  return [...new Set(Array.from(body.matchAll(MENTION_TOKEN_PATTERN), (match) => match[1] ?? ""))]
    .filter((userId) => userId.length > 0);
}

/**
 * Splits a body into text and mentions. `mentions` holds the live admins of the comment, as the
 * server returns them. A token of another user becomes plain text, with no name.
 */
export function renderCommentSegments({
  body,
  mentions,
}: {
  body: string;
  mentions: readonly CommentMention[];
}): CommentSegment[] {
  const names = new Map(mentions.map(({ userId, name }) => [userId, name]));
  const segments: CommentSegment[] = [];
  let textStart = 0;

  for (const match of body.matchAll(MENTION_TOKEN_PATTERN)) {
    const userId = match[1] ?? "";
    const name = names.get(userId);

    pushText({ segments, text: body.slice(textStart, match.index) });
    if (name === undefined) {
      pushText({ segments, text: FORMER_ADMIN_MENTION_TEXT });
    } else {
      segments.push({ type: "mention", userId, name });
    }
    textStart = match.index + match[0].length;
  }

  pushText({ segments, text: body.slice(textStart) });

  return segments;
}

/** The name of an admin in a mention, a comment, and a notification. The email stands in for no name. */
export function formatAdminDisplayName({
  firstName,
  lastName,
  email,
}: {
  firstName: string | null;
  lastName: string | null;
  email: string | null;
}): string {
  const fullName = [firstName, lastName].filter(Boolean).join(" ").trim();

  return fullName || email || "Admin";
}

// Joins text next to text, so a former admin mention reads as one run of plain text.
function pushText({ segments, text }: { segments: CommentSegment[]; text: string }): void {
  if (text.length === 0) {
    return;
  }

  const last = segments.at(-1);

  if (last?.type === "text") {
    last.text += text;
    return;
  }

  segments.push({ type: "text", text });
}

/** A mention of a live admin, with the current name. */
export interface CommentMention {
  userId: string;
  name: string;
}

type CommentSegment =
  | { type: "text"; text: string }
  | { type: "mention"; userId: string; name: string };
