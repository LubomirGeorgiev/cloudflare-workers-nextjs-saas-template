import { describe, expect, it } from "vitest";

import { ADMIN_ALERT_COMMENT_BODY_MAX_LENGTH } from "@/constants";
import { ADMIN_ALERT_COMMENT_MENTIONS_MAX } from "@/lib/admin-alerts/alert-comment-rules";
import { formatMentionToken, parseMentionedUserIds } from "@/lib/admin-alerts/alert-mentions";

import {
  filterMentionOptions,
  findMentionQuery,
  insertMentionToken,
  selectCommentDraft,
  selectComposerKeyAction,
} from "./composer-rules";

describe("findMentionQuery", () => {
  it("finds the query after an @ at the start or after a space", () => {
    expect(findMentionQuery({ value: "@", caret: 1 })).toEqual({ start: 0, query: "" });
    expect(findMentionQuery({ value: "hi @ann", caret: 7 })).toEqual({ start: 3, query: "ann" });
  });

  it("keeps a space inside the query, so a full name matches", () => {
    expect(findMentionQuery({ value: "@Ann Lee", caret: 8 })).toEqual({ start: 0, query: "Ann Lee" });
  });

  it("reads only the text before the caret", () => {
    expect(findMentionQuery({ value: "@ann rest", caret: 4 })).toEqual({ start: 0, query: "ann" });
  });

  it("ignores an @ inside a word, such as an email address", () => {
    expect(findMentionQuery({ value: "mail me@example.com", caret: 19 })).toBeNull();
  });

  it("ignores a stored token and text after it", () => {
    const value = `${formatMentionToken("usr_abc")} `;

    expect(findMentionQuery({ value, caret: value.length })).toBeNull();
    expect(findMentionQuery({ value: "@[usr", caret: 5 })).toBeNull();
  });

  it("closes on a new line, a leading space, or a long query", () => {
    expect(findMentionQuery({ value: "@ann\nnext", caret: 9 })).toBeNull();
    expect(findMentionQuery({ value: "@ ann", caret: 5 })).toBeNull();
    const long = `@${"a".repeat(41)}`;

    expect(findMentionQuery({ value: long, caret: long.length })).toBeNull();
  });

  it("returns null with no @", () => {
    expect(findMentionQuery({ value: "plain text", caret: 10 })).toBeNull();
  });
});

describe("insertMentionToken", () => {
  it("puts the token in place of the query and moves the caret after it", () => {
    const value = "ping @an please";
    const caret = 8;
    const mentionQuery = findMentionQuery({ value, caret });

    expect(mentionQuery).not.toBeNull();
    if (!mentionQuery) {
      return;
    }

    const result = insertMentionToken({ value, mentionQuery, caret, userId: "usr_abc" });
    const token = formatMentionToken("usr_abc");

    expect(result.value).toBe(`ping ${token} please`);
    expect(result.caret).toBe("ping ".length + token.length + 1);
    expect(parseMentionedUserIds(result.value)).toEqual(["usr_abc"]);
  });

  it("adds a space when no space follows the query", () => {
    const value = "@an";
    const result = insertMentionToken({ value, mentionQuery: { start: 0, query: "an" }, caret: 3, userId: "usr_abc" });

    expect(result.value).toBe(`${formatMentionToken("usr_abc")} `);
    expect(result.caret).toBe(result.value.length);
  });
});

describe("filterMentionOptions", () => {
  const options = [
    { id: "usr_1", name: "Ann Lee", email: "ann@example.com" },
    { id: "usr_2", name: "Bob Stone", email: null },
    { id: "usr_3", name: "Cara Annis", email: "cara@example.com" },
  ];

  it("matches the name or the email, case-insensitive", () => {
    expect(filterMentionOptions({ options, query: "ann" }).map(({ id }) => id)).toEqual(["usr_1", "usr_3"]);
    expect(filterMentionOptions({ options, query: "CARA@" }).map(({ id }) => id)).toEqual(["usr_3"]);
  });

  it("returns every option for an empty query, up to the cap", () => {
    const many = Array.from({ length: 20 }, (_, index) => ({ id: `usr_${index}`, name: `Admin ${index}`, email: null }));

    expect(filterMentionOptions({ options, query: "" })).toHaveLength(options.length);
    expect(filterMentionOptions({ options: many, query: "" }).length).toBeLessThan(many.length);
  });
});

describe("selectComposerKeyAction", () => {
  it("moves, chooses, and closes only while the list has options", () => {
    expect(selectComposerKeyAction({ key: "ArrowDown", hasOptions: true, isModified: false })).toBe("next");
    expect(selectComposerKeyAction({ key: "ArrowUp", hasOptions: true, isModified: false })).toBe("previous");
    expect(selectComposerKeyAction({ key: "Enter", hasOptions: true, isModified: false })).toBe("choose");
    expect(selectComposerKeyAction({ key: "Tab", hasOptions: true, isModified: false })).toBe("choose");
    expect(selectComposerKeyAction({ key: "Escape", hasOptions: true, isModified: false })).toBe("close");
  });

  it("leaves the keys to the textarea with no options", () => {
    expect(selectComposerKeyAction({ key: "Enter", hasOptions: false, isModified: false })).toBeNull();
    expect(selectComposerKeyAction({ key: "ArrowDown", hasOptions: false, isModified: false })).toBeNull();
    expect(selectComposerKeyAction({ key: "a", hasOptions: true, isModified: false })).toBeNull();
  });

  it("sends on Ctrl+Enter or Cmd+Enter, also while the list is open", () => {
    expect(selectComposerKeyAction({ key: "Enter", hasOptions: false, isModified: true })).toBe("submit");
    expect(selectComposerKeyAction({ key: "Enter", hasOptions: true, isModified: true })).toBe("submit");
  });
});

describe("selectCommentDraft", () => {
  it("cannot send an empty or blank draft", () => {
    expect(selectCommentDraft("").isSendable).toBe(false);
    expect(selectCommentDraft("   \n ").isSendable).toBe(false);
  });

  it("counts the trimmed length and refuses a draft over the limit", () => {
    const atLimit = `  ${"a".repeat(ADMIN_ALERT_COMMENT_BODY_MAX_LENGTH)}  `;

    expect(selectCommentDraft(atLimit)).toMatchObject({ length: ADMIN_ALERT_COMMENT_BODY_MAX_LENGTH, isSendable: true });
    expect(selectCommentDraft(`${atLimit}a`)).toMatchObject({ isOverLength: true, isSendable: false });
  });

  it("counts each mentioned user once and refuses a draft over the mention cap", () => {
    const tokens = (count: number) => Array.from({ length: count }, (_, index) => formatMentionToken(`usr_${index}`)).join(" ");

    expect(selectCommentDraft(`${tokens(2)} ${formatMentionToken("usr_0")}`).mentionCount).toBe(2);
    expect(selectCommentDraft(tokens(ADMIN_ALERT_COMMENT_MENTIONS_MAX)).isSendable).toBe(true);
    expect(selectCommentDraft(tokens(ADMIN_ALERT_COMMENT_MENTIONS_MAX + 1))).toMatchObject({
      isOverMentions: true,
      isSendable: false,
    });
  });
});
