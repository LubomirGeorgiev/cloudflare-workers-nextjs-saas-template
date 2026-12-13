import { describe, expect, it } from "vitest";

import { D1_LIKE_PATTERN_MAX_BYTES, LIKE_ESCAPE_CHARACTER, containsLikePattern, escapeLikePattern } from "./escape-like";

describe("escapeLikePattern", () => {
  it("escapes the two LIKE wildcards", () => {
    expect(escapeLikePattern("100%_done")).toBe("100\\%\\_done");
  });

  it("escapes the escape character first, so an escaped wildcard cannot become a real one", () => {
    expect(escapeLikePattern("a\\%")).toBe("a\\\\\\%");
  });

  it("uses the one escape character", () => {
    expect(escapeLikePattern("%")).toBe(`${LIKE_ESCAPE_CHARACTER}%`);
  });

  it("leaves plain text unchanged", () => {
    expect(escapeLikePattern("nas-01.backup")).toBe("nas-01.backup");
  });
});

describe("containsLikePattern", () => {
  it("wraps the escaped text in wildcards", () => {
    expect(containsLikePattern("%")).toBe("%\\%%");
  });

  it("keeps a text that fits the D1 limit whole", () => {
    const text = "a".repeat(D1_LIKE_PATTERN_MAX_BYTES - 2);

    expect(containsLikePattern(text)).toBe(`%${text}%`);
  });

  it("cuts a longer text to its longest start that fits the D1 limit", () => {
    const text = "a".repeat(D1_LIKE_PATTERN_MAX_BYTES * 2);

    expect(containsLikePattern(text)).toBe(`%${text.slice(0, D1_LIKE_PATTERN_MAX_BYTES - 2)}%`);
  });

  it("counts the escapes and never cuts one in half", () => {
    const pattern = containsLikePattern("%".repeat(D1_LIKE_PATTERN_MAX_BYTES));

    expect(utf8Length(pattern)).toBeLessThanOrEqual(D1_LIKE_PATTERN_MAX_BYTES);
    expect(pattern).toMatch(/^%(?:\\%)+%$/);
  });

  it("counts bytes, not characters, and never cuts a character in half", () => {
    const pattern = containsLikePattern("é😀".repeat(D1_LIKE_PATTERN_MAX_BYTES));

    expect(utf8Length(pattern)).toBeLessThanOrEqual(D1_LIKE_PATTERN_MAX_BYTES);
    expect(pattern).not.toContain("�");
    expect("é😀".repeat(D1_LIKE_PATTERN_MAX_BYTES).startsWith(pattern.slice(1, -1))).toBe(true);
  });
});

function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}
