import { describe, expect, test } from "vitest";

import {
  buildCommentNotificationText,
  selectAddedMentions,
  selectCommentRecipients,
  selectRefusedMentions,
} from "@/lib/admin-alerts/alert-comment-rules";

describe("selectCommentRecipients", () => {
  test("notifies the mentioned users and the earlier commenters, each once", () => {
    const recipients = selectCommentRecipients({
      authorId: "usr_author",
      mentionedUserIds: ["usr_a", "usr_b"],
      previousCommenterIds: ["usr_b", "usr_c"],
    });

    expect(recipients).toEqual([
      { userId: "usr_a", mentioned: true },
      { userId: "usr_b", mentioned: true },
      { userId: "usr_c", mentioned: false },
    ]);
  });

  test("never notifies the author, also when the author mentions themselves or commented before", () => {
    const recipients = selectCommentRecipients({
      authorId: "usr_author",
      mentionedUserIds: ["usr_author"],
      previousCommenterIds: ["usr_author"],
    });

    expect(recipients).toEqual([]);
  });

  // The edit form of the call: the added mentions and no commenters.
  test("on an edit notifies only the added mentions", () => {
    const added = selectAddedMentions({ before: ["usr_a"], after: ["usr_a", "usr_b"] });

    expect(selectCommentRecipients({ authorId: "usr_author", mentionedUserIds: added, previousCommenterIds: [] }))
      .toEqual([{ userId: "usr_b", mentioned: true }]);
  });
});

describe("selectAddedMentions", () => {
  test("keeps the new mentions in order and drops the kept and the removed ones", () => {
    expect(selectAddedMentions({ before: ["usr_a", "usr_b"], after: ["usr_c", "usr_a", "usr_d"] }))
      .toEqual(["usr_c", "usr_d"]);
  });

  test("a removed and then added mention counts as new", () => {
    expect(selectAddedMentions({ before: [], after: ["usr_a"] })).toEqual(["usr_a"]);
  });
});

describe("selectRefusedMentions", () => {
  const liveAdminIds = new Set(["usr_admin"]);

  test("refuses a new mention of a user who is not a live admin", () => {
    expect(selectRefusedMentions({ mentionedUserIds: ["usr_admin", "usr_user"], liveAdminIds })).toEqual(["usr_user"]);
  });

  // An edit must not fail because an admin that the comment mentioned was demoted later.
  test("keeps a mention that the comment already had", () => {
    expect(selectRefusedMentions({
      mentionedUserIds: ["usr_admin", "usr_demoted"],
      keptUserIds: ["usr_demoted"],
      liveAdminIds,
    })).toEqual([]);
  });
});

describe("buildCommentNotificationText", () => {
  test("says mentioned or commented, with the author and the alert title", () => {
    const base = { authorName: "Ana", alertTitle: "Heartbeat missed" };
    const mentioned = buildCommentNotificationText({ ...base, mentioned: true });
    const commented = buildCommentNotificationText({ ...base, mentioned: false });

    expect(mentioned).not.toBe(commented);
    for (const text of [mentioned, commented]) {
      expect(text).toContain(base.authorName);
      expect(text).toContain(base.alertTitle);
    }
  });

  test("shortens a long name, so the alert title stays", () => {
    const text = buildCommentNotificationText({ authorName: "A".repeat(500), alertTitle: "Heartbeat missed", mentioned: true });

    expect(text.length).toBeLessThan(200);
    expect(text).toContain("Heartbeat missed");
  });
});
