import { beforeAll, test } from "vitest";

import { ADMIN_ALERTS_PATH } from "@/constants";
import { ADMIN_ALERT_KINDS, type AdminAlertKind } from "@/lib/admin-alerts/alert-kinds";
import { selectAdminAlertPath } from "@/lib/admin-alerts/alert-rules";
import { formatMentionToken } from "@/lib/admin-alerts/alert-mentions";
import {
  clickAppRole,
  expectAppPathname,
  expectAppRole,
  expectAppText,
  expectAppToast,
  expectNoAppText,
  fillAppLabel,
} from "./app-frame";
import { createVerifiedUserInLocalD1, SEEDED_USER_PASSWORD, signInWithPassword } from "./auth-helpers";
import { queryLocalD1, sqlStringLiteral } from "./local-wrangler-state";

// Any registered kind works. The title comes from the registry, so a fork that renames kinds passes.
const ALERT_KIND = Object.keys(ADMIN_ALERT_KINDS)[0] as AdminAlertKind;
const ALERT_DEFINITION = ADMIN_ALERT_KINDS[ALERT_KIND];
// A future `lastSeenAt` puts the seeded alert first in the unread list, above alerts of other specs.
const LAST_SEEN_AHEAD_SECONDS = 3_600;

const uniqueId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const authorEmail = `alert-author-${uniqueId}@example.com`;
const mentionedEmail = `alert-mentioned-${uniqueId}@example.com`;
const mentionedLastName = `Mentioned${uniqueId.replace(/\W/g, "")}`;
const mentionedName = `Alert ${mentionedLastName}`;
const alertId = `aal_e2e_${uniqueId}`;
let mentionedUserId: string;

beforeAll(async () => {
  await Promise.all([
    createVerifiedUserInLocalD1({ email: authorEmail, firstName: "Alert", lastName: "Author", role: "admin" }),
    createVerifiedUserInLocalD1({
      email: mentionedEmail,
      firstName: "Alert",
      lastName: mentionedLastName,
      role: "admin",
    }),
  ]);
  mentionedUserId = await queryLocalD1({
    sql: `select id from user where email = ${sqlStringLiteral(mentionedEmail)} limit 1;`,
  });
  await seedAlert();
});

test("lets an admin open an alert, then add, edit, and delete a comment with a mention", async () => {
  await signInWithPassword({ email: authorEmail, password: SEEDED_USER_PASSWORD, redirectPath: ADMIN_ALERTS_PATH });

  await expectAppRole("button", "Copy link");
  await clickAppRole("link", ALERT_DEFINITION.title, { exact: true });
  await expectAppPathname(selectAdminAlertPath(alertId));
  await expectAppRole("button", "Copy link");
  await expectAppText("No comments yet", { exact: false });

  await fillAppLabel({ label: "Add a comment", value: `Please check @${mentionedLastName}` });
  await clickAppRole("option", mentionedName);
  await clickAppRole("button", "Comment", { exact: true });
  await expectAppToast("Comment added.");
  await expectAppText(`@${mentionedName}`, { exact: true });

  await clickAppRole("button", "Edit", { exact: true });
  await fillAppLabel({ label: "Edit comment", value: `Fixed now, ${formatMentionToken(mentionedUserId)}` });
  await clickAppRole("button", "Save", { exact: true });
  await expectAppToast("Comment saved.");
  await expectAppText("(edited)", { exact: true });
  await expectAppText(`@${mentionedName}`, { exact: true });

  await clickAppRole("button", "Delete", { exact: true });
  await clickAppRole("button", "Delete comment", { exact: true });
  await expectAppToast("Comment deleted.");
  await expectNoAppText("(edited)", { exact: true });
  await expectAppText("No comments yet", { exact: false });
});

async function seedAlert(): Promise<void> {
  const now = Math.floor(Date.now() / 1_000);

  await queryLocalD1({
    sql: `
      insert into admin_alert (
        id, createdAt, updatedAt, updateCounter, kind, severity, dedupeKey, subjectType,
        subjectId, teamId, count, firstSeenAt, lastSeenAt, readAt, readByUserId, details, pushedAt
      )
      values (
        ${sqlStringLiteral(alertId)}, ${now}, ${now}, 0,
        ${sqlStringLiteral(ALERT_KIND)}, ${sqlStringLiteral(ALERT_DEFINITION.severity)},
        ${sqlStringLiteral(`e2e:${uniqueId}`)}, ${sqlStringLiteral(ALERT_DEFINITION.subjectType)},
        null, null, 1, ${now}, ${now + LAST_SEEN_AHEAD_SECONDS}, null, null, null, ${now}
      );
    `,
  });
}
