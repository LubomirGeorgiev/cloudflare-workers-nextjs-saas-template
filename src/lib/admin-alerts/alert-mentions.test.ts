import { describe, expect, test } from "vitest";

import {
  formatAdminDisplayName,
  formatMentionToken,
  parseMentionedUserIds,
  renderCommentSegments,
} from "@/lib/admin-alerts/alert-mentions";

const ANA = { userId: "usr_ana", name: "Ana Müller" };
const BO = { userId: "usr_bo-2", name: "Bo" };

describe("formatMentionToken and parseMentionedUserIds", () => {
  test("a formatted token parses back to its user id", () => {
    expect(parseMentionedUserIds(`Hi ${formatMentionToken(ANA.userId)}!`)).toEqual([ANA.userId]);
  });

  test("returns each user once, in the order of the first token", () => {
    const body = [BO.userId, ANA.userId, BO.userId].map(formatMentionToken).join(" and ");

    expect(parseMentionedUserIds(body)).toEqual([BO.userId, ANA.userId]);
  });

  test("ignores text that only looks like a token", () => {
    expect(parseMentionedUserIds("mail@[usr_1 ] @[] @[usr 1] @usr_1 [usr_1]")).toEqual([]);
  });
});

describe("renderCommentSegments", () => {
  test("names each live admin and keeps the text around the tokens", () => {
    const body = `Ping ${formatMentionToken(ANA.userId)}, see ${formatMentionToken(BO.userId)}.`;

    expect(renderCommentSegments({ body, mentions: [ANA, BO] })).toEqual([
      { type: "text", text: "Ping " },
      { type: "mention", ...ANA },
      { type: "text", text: ", see " },
      { type: "mention", ...BO },
      { type: "text", text: "." },
    ]);
  });

  // A former admin: the server leaves the user out of `mentions`, so no name shows.
  test("renders a token of a user who is not in the mentions as plain text with no name or id", () => {
    const segments = renderCommentSegments({ body: `Ask ${formatMentionToken("usr_gone")} now`, mentions: [ANA] });

    expect(segments).toHaveLength(1);
    expect(segments[0]?.type).toBe("text");
    expect(JSON.stringify(segments)).not.toContain("usr_gone");
  });

  test("a body with no token is one text segment", () => {
    expect(renderCommentSegments({ body: "All good", mentions: [] })).toEqual([{ type: "text", text: "All good" }]);
  });
});

describe("formatAdminDisplayName", () => {
  test.each([
    { user: { firstName: "Ana", lastName: "Müller", email: "ana@example.com" }, expected: "Ana Müller" },
    { user: { firstName: "Ana", lastName: null, email: "ana@example.com" }, expected: "Ana" },
    { user: { firstName: null, lastName: null, email: "ana@example.com" }, expected: "ana@example.com" },
  ])("names $expected", ({ user, expected }) => {
    expect(formatAdminDisplayName(user)).toBe(expected);
  });

  test("never returns an empty name", () => {
    expect(formatAdminDisplayName({ firstName: null, lastName: null, email: null }).length).toBeGreaterThan(0);
  });
});
