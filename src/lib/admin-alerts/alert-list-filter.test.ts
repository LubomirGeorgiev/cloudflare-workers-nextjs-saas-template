import { describe, expect, it } from "vitest";

import { DAY_IN_MS } from "@/constants";
import {
  ADMIN_ALERT_KINDS,
  ADMIN_ALERT_SOURCES,
  selectAdminAlertKindSource,
  type AdminAlertKind,
} from "@/lib/admin-alerts/alert-kinds";
import {
  ADMIN_ALERT_COMMENT_FILTERS,
  ADMIN_ALERT_LAST_SEEN_WINDOWS,
  ADMIN_ALERT_SEARCH_MAX_LENGTH,
  hasNarrowingAlertFilter,
  selectAlertListFilter,
  selectAlertSearchText,
  selectKindsMatchingText,
  selectLastSeenCutoff,
  selectSourceKinds,
} from "@/lib/admin-alerts/alert-list-filter";

const KINDS = Object.keys(ADMIN_ALERT_KINDS) as AdminAlertKind[];
const NOW = new Date("2026-06-01T12:00:00.000Z");
const VIEWER = "usr_viewer";
const REMOVED_KIND = "kind_that_a_later_deploy_removed";

function titleWords(kind: AdminAlertKind): string[] {
  return ADMIN_ALERT_KINDS[kind].title.toLowerCase().split(" ");
}

// The SQL builder applies the decision as `IN` or `NOT IN`; this mirrors it for a stored kind.
function sourceMatches({ kind, source }: { kind: string; source: typeof ADMIN_ALERT_SOURCES[keyof typeof ADMIN_ALERT_SOURCES] }) {
  const { isExcluded, kinds } = selectSourceKinds(source);
  const isListed = (kinds as string[]).includes(kind);

  return isExcluded ? !isListed : isListed;
}

describe("selectSourceKinds", () => {
  it.each(Object.values(ADMIN_ALERT_SOURCES))("keeps exactly the kinds whose source is %s", (source) => {
    for (const kind of [...KINDS, REMOVED_KIND]) {
      expect(sourceMatches({ kind, source })).toBe(selectAdminAlertKindSource(kind) === source);
    }
  });

  it("puts a kind that the registry no longer has in exactly one source", () => {
    const matches = Object.values(ADMIN_ALERT_SOURCES).filter((source) => sourceMatches({ kind: REMOVED_KIND, source }));

    expect(matches).toEqual([selectAdminAlertKindSource(REMOVED_KIND)]);
  });
});

describe("selectKindsMatchingText", () => {
  it.each(KINDS)("finds %s from its title in any case", (kind) => {
    const { title } = ADMIN_ALERT_KINDS[kind];

    expect(selectKindsMatchingText(title.toUpperCase())).toContain(kind);
    expect(selectKindsMatchingText(` ${title.toLowerCase()} `)).toContain(kind);
  });

  it("needs each word, in any order", () => {
    for (const kind of KINDS) {
      const words = ADMIN_ALERT_KINDS[kind].title.split(" ");

      if (words.length > 1) {
        expect(selectKindsMatchingText([...words].reverse().join(" "))).toContain(kind);
      }
    }
  });

  it("matches one word of a title, and only the titles that have it", () => {
    const [kind] = KINDS;
    const word = titleWords(kind).at(-1) ?? "";
    const expected = KINDS.filter((candidate) => titleWords(candidate).includes(word));

    expect(selectKindsMatchingText(word)).toEqual(expected);
  });

  it("matches the start of a title word", () => {
    for (const kind of KINDS) {
      for (const word of titleWords(kind)) {
        expect(selectKindsMatchingText(word.slice(0, 2))).toContain(kind);
      }
    }
  });

  it("does not match text inside a title word", () => {
    const allTitleWords = KINDS.flatMap(titleWords);
    // A part from inside a word that no title word starts with, so no kind may match it.
    const inner = allTitleWords
      .flatMap((word) => [word.slice(1), word.slice(2)])
      .filter((part) => part.length > 1 && !allTitleWords.some((word) => word.startsWith(part)));

    expect(inner.length).toBeGreaterThan(0);
    for (const part of inner) {
      expect(selectKindsMatchingText(part)).toEqual([]);
    }
  });

  it("matches nothing for text in no title, for wildcards, and for blank text", () => {
    expect(selectKindsMatchingText("zzz-no-such-title")).toEqual([]);
    expect(selectKindsMatchingText("%")).toEqual([]);
    expect(selectKindsMatchingText("   ")).toEqual([]);
  });
});

describe("selectLastSeenCutoff", () => {
  it.each([
    [ADMIN_ALERT_LAST_SEEN_WINDOWS.DAY, 1],
    [ADMIN_ALERT_LAST_SEEN_WINDOWS.WEEK, 7],
    [ADMIN_ALERT_LAST_SEEN_WINDOWS.MONTH, 30],
  ] as const)("goes back from now for %s", (window, days) => {
    expect(selectLastSeenCutoff({ window, now: NOW })).toEqual(new Date(NOW.getTime() - days * DAY_IN_MS));
  });
});

describe("selectAlertSearchText", () => {
  it("trims the text and treats blank text as no search", () => {
    expect(selectAlertSearchText("  nas-01 ")).toBe("nas-01");
    expect(selectAlertSearchText("   ")).toBeNull();
    expect(selectAlertSearchText("")).toBeNull();
    expect(selectAlertSearchText(null)).toBeNull();
    expect(selectAlertSearchText(undefined)).toBeNull();
  });

  it("cuts text longer than the maximum", () => {
    expect(selectAlertSearchText("a".repeat(ADMIN_ALERT_SEARCH_MAX_LENGTH + 5))).toHaveLength(ADMIN_ALERT_SEARCH_MAX_LENGTH);
  });
});

describe("selectAlertListFilter", () => {
  it("decides nothing when no filter is set", () => {
    expect(selectAlertListFilter({ viewerUserId: VIEWER, now: NOW })).toEqual({
      sourceKinds: null,
      kind: null,
      subjectId: null,
      comments: null,
      lastSeenAfter: null,
      search: null,
    });
  });

  it("keeps each filter as its decision", () => {
    const [kind] = KINDS;
    const decision = selectAlertListFilter({
      source: ADMIN_ALERT_SOURCES.EXTERNAL,
      kind,
      subjectId: "hbc_one",
      comments: ADMIN_ALERT_COMMENT_FILTERS.HAS,
      lastSeen: ADMIN_ALERT_LAST_SEEN_WINDOWS.WEEK,
      viewerUserId: VIEWER,
      now: NOW,
    });

    expect(decision).toMatchObject({
      sourceKinds: selectSourceKinds(ADMIN_ALERT_SOURCES.EXTERNAL),
      kind,
      subjectId: "hbc_one",
      comments: { mentionedUserId: null },
      lastSeenAfter: selectLastSeenCutoff({ window: ADMIN_ALERT_LAST_SEEN_WINDOWS.WEEK, now: NOW }),
    });
  });

  it("uses the viewer for mentions, and no filter for any comment state", () => {
    expect(selectAlertListFilter({ comments: ADMIN_ALERT_COMMENT_FILTERS.MENTIONS_ME, viewerUserId: VIEWER, now: NOW }).comments)
      .toEqual({ mentionedUserId: VIEWER });
    expect(selectAlertListFilter({ comments: ADMIN_ALERT_COMMENT_FILTERS.ANY, viewerUserId: VIEWER, now: NOW }).comments)
      .toBeNull();
  });

  it("escapes the search pattern and adds the kinds whose title matches", () => {
    const [kind] = KINDS;
    const { title } = ADMIN_ALERT_KINDS[kind];

    expect(selectAlertListFilter({ q: " 50%_x ", viewerUserId: VIEWER, now: NOW }).search)
      .toEqual({ text: "50%_x", pattern: "%50\\%\\_x%", kinds: [] });
    expect(selectAlertListFilter({ q: title, viewerUserId: VIEWER, now: NOW }).search?.kinds).toContain(kind);
  });
});

describe("hasNarrowingAlertFilter", () => {
  it("is false for no filter, a blank search, and any comment state", () => {
    expect(hasNarrowingAlertFilter({})).toBe(false);
    expect(hasNarrowingAlertFilter({ q: "  ", comments: ADMIN_ALERT_COMMENT_FILTERS.ANY })).toBe(false);
  });

  it("is true for each filter", () => {
    const [kind] = KINDS;

    for (const input of [
      { source: ADMIN_ALERT_SOURCES.INTERNAL },
      { kind },
      { subjectId: "akey_one" },
      { comments: ADMIN_ALERT_COMMENT_FILTERS.HAS },
      { lastSeen: ADMIN_ALERT_LAST_SEEN_WINDOWS.DAY },
      { q: "x" },
    ]) {
      expect(hasNarrowingAlertFilter(input)).toBe(true);
    }
  });
});
