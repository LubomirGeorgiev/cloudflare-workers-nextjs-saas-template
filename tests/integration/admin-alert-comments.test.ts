/// <reference types="@cloudflare/vitest-plugin/types" />

// Alert comments against a real D1: the admin API (authz, own-only edit and delete, caps, mention
// rules), the notify job (recipients, switches, retries, former admins), and the retention purge.
// The push service, the email queue, and the notify enqueue are mocks, so no request leaves the test.

import { beforeEach, describe, expect, test, vi } from "vitest";

const { enqueueNotifyMock, sendCommentEmailsMock, sendWebPushMock } = vi.hoisted(() => ({
  enqueueNotifyMock: vi.fn(async (__params: { commentId: string; event: string; addedMentionIds?: readonly string[] }) => undefined),
  sendCommentEmailsMock: vi.fn(async (__params: {
    alertId: string;
    recipients: readonly { userId: string; dedupeKey: string; summary: string }[];
  }) => undefined),
  sendWebPushMock: vi.fn(async ({ subscription }: { subscription: { endpoint: string }; payload: { title: string; body: string; url: string; tag: string } }) => {
    if (subscription.endpoint.endsWith("/transient")) {
      return { ok: false, gone: false, status: 503, transient: true };
    }

    return { ok: true };
  }),
}));

vi.mock("@/lib/push/web-push", () => ({ isWebPushConfigured: () => true, sendWebPush: sendWebPushMock }));
vi.mock("@/utils/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/email")>()),
  sendAdminAlertCommentEmails: sendCommentEmailsMock,
}));
vi.mock("@/lib/scheduler/enqueue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/scheduler/enqueue")>()),
  enqueueAdminAlertCommentNotify: enqueueNotifyMock,
  enqueueAdminAlertPushes: vi.fn(async () => undefined),
}));

import { eq, inArray } from "drizzle-orm";

import { ROLES_ENUM, type UserRole } from "@/app/enums";
import { DAY_IN_MS } from "@/constants";
import { getDB } from "@/db";
import {
  adminAlertCommentTable,
  adminAlertTable,
  adminNotificationPreferenceTable,
  userTable,
} from "@/db/schema";
import { DEFAULT_LOCALE } from "@/i18n/config";
import {
  ADMIN_ALERT_COMMENT_EVENTS,
  ADMIN_ALERT_COMMENT_MENTIONS_MAX,
  ADMIN_ALERT_COMMENTS_PER_ALERT_MAX,
} from "@/lib/admin-alerts/alert-comment-rules";
import { addAdminAlertComment, editAdminAlertComment, listMentionableAdmins } from "@/lib/admin-alerts/alert-comments";
import { ADMIN_ALERT_KINDS, type AdminAlertKind } from "@/lib/admin-alerts/alert-kinds";
import { formatMentionToken } from "@/lib/admin-alerts/alert-mentions";
import {
  READ_ADMIN_ALERT_RETENTION_DAYS,
  buildAlertDedupeKey,
  selectAdminAlertPath,
} from "@/lib/admin-alerts/alert-rules";
import { recordAdminAlert } from "@/lib/admin-alerts/record-admin-alert";
import { purgeExpiredAdminAlerts } from "@/lib/maintenance/retention";
import { processAdminAlertCommentNotifyJob } from "@/lib/push/alert-comment-notify-job";
import { PUSH_SEVERITY_LEVELS } from "@/lib/push/push-rules";
import { absoluteLocalizedUrl } from "@/utils/i18n-urls";

import { pathFor, seedKey, send, uid } from "./helpers/admin-api";
import { seedAdminPushDevice } from "./helpers/admin-push-device";

const db = getDB();
const READ_SCOPE = "admin:alerts:read";
const WRITE_SCOPE = "admin:alerts:write";
const INGEST_SCOPE = "admin:alerts:ingest";
const DELIVERY_VERSION = 1_800_000_000;

const KINDS = Object.keys(ADMIN_ALERT_KINDS) as AdminAlertKind[];
// A kind with a fixed severity: `recordAdminAlert` takes no `severity` for it.
const FIXED_KIND = KINDS.find((kind) => !("severityFromSender" in ADMIN_ALERT_KINDS[kind])) as Exclude<
  AdminAlertKind,
  "external_alert"
>;

// The store logs one line per alert by design; the tests do not need it on the console.
vi.spyOn(console, "error").mockImplementation(() => undefined);
vi.spyOn(console, "warn").mockImplementation(() => undefined);

interface CommentBody {
  id: string;
  alertId: string;
  author: { userId: string; name: string };
  body: string;
  mentions: { userId: string; name: string }[];
  createdAt: string;
  editedAt: string | null;
}

interface ResponseBody extends Partial<CommentBody> {
  code?: string;
  detail?: string;
  comments?: CommentBody[];
  deleted?: boolean;
  alertUrl?: string;
}

async function seedUser({ role = ROLES_ENUM.ADMIN, bannedAt = null }: { role?: UserRole; bannedAt?: Date | null } = {}) {
  const id = uid("usr");
  await db.insert(userTable).values({
    id,
    firstName: `First ${id}`,
    email: `${id}@example.com`,
    emailVerified: new Date(),
    role,
    bannedAt,
  });

  return id;
}

/** An admin with a key that holds the alert read and write scopes. */
async function seedStaff(scopes: string[] = [READ_SCOPE, WRITE_SCOPE]) {
  const userId = await seedUser();

  return { userId, secret: (await seedKey({ userId, scopes })).secret };
}

async function seedAlert(): Promise<string> {
  const subjectId = uid("subj");
  await recordAdminAlert({ kind: FIXED_KIND, subjectId });
  const [row] = await db
    .select({ id: adminAlertTable.id })
    .from(adminAlertTable)
    .where(eq(adminAlertTable.dedupeKey, buildAlertDedupeKey({ kind: FIXED_KIND, subjectId })));

  if (!row) {
    throw new Error("seed alert was not stored");
  }

  return row.id;
}

async function seedDevice({
  userId,
  path = "ok",
  commentsEnabled = null,
}: {
  userId: string;
  path?: string;
  commentsEnabled?: boolean | null;
}): Promise<string> {
  const endpoint = `https://fcm.googleapis.com/fcm/send/${uid("ep")}/${path}`;
  await seedAdminPushDevice({
    userId,
    endpoint,
    // The severity level does not apply to comments: a device with alerts off still gets them.
    settings: {
      severityLevel: PUSH_SEVERITY_LEVELS.OFF,
      internalEnabled: false,
      externalEnabled: false,
      commentsEnabled,
    },
  });

  return endpoint;
}

function commentsPath(alertId: string): string {
  return pathFor({ operationId: "adminAddAlertComment", params: { alertId } });
}

function commentPath({ alertId, commentId }: { alertId: string; commentId: string }): string {
  return pathFor({ operationId: "adminEditAlertComment", params: { alertId, commentId } });
}

function addComment({ secret, alertId, body }: { secret: string; alertId: string; body: string }) {
  return send<ResponseBody>({ method: "POST", path: commentsPath(alertId), secret, body: { body } });
}

function sentEndpoints(): string[] {
  return sendWebPushMock.mock.calls.map(([params]) => params.subscription.endpoint);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("the alert and comment operations", () => {
  test("adminGetAlert resolves an alert link, and an unknown id is NOT_FOUND", async () => {
    const staff = await seedStaff();
    const alertId = await seedAlert();

    const found = await send<ResponseBody>({ path: pathFor({ operationId: "adminGetAlert", params: { alertId } }), secret: staff.secret });
    const missing = await send<ResponseBody>({
      path: pathFor({ operationId: "adminGetAlert", params: { alertId: uid("aal") } }),
      secret: staff.secret,
    });

    expect(found.status).toBe(200);
    expect(found.body.id).toBe(alertId);
    expect(found.body.alertUrl).toBe(absoluteLocalizedUrl({ pathname: selectAdminAlertPath(alertId), locale: DEFAULT_LOCALE }));
    expect(found.body.alertUrl?.endsWith(`/${alertId}`)).toBe(true);
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe("NOT_FOUND");
  });

  test("add, list, edit, and delete: the caller is the author, and only new mentions notify on an edit", async () => {
    const author = await seedStaff();
    const [mentionedId, addedId] = await Promise.all([seedUser(), seedUser()]);
    const alertId = await seedAlert();

    const added = await addComment({ secret: author.secret, alertId, body: `Look ${formatMentionToken(mentionedId)}` });

    expect(added.status).toBe(200);
    expect(added.body).toMatchObject({ alertId, author: { userId: author.userId }, editedAt: null });
    expect(added.body.mentions?.map(({ userId }) => userId)).toEqual([mentionedId]);
    const commentId = added.body.id ?? "";
    expect(enqueueNotifyMock).toHaveBeenCalledExactlyOnceWith({ commentId, event: ADMIN_ALERT_COMMENT_EVENTS.CREATED });

    const listed = await send<ResponseBody>({ path: commentsPath(alertId), secret: author.secret });
    expect(listed.status).toBe(200);
    expect(listed.body.comments?.map(({ id }) => id)).toEqual([commentId]);

    enqueueNotifyMock.mockClear();
    const editedBody = `Look ${formatMentionToken(mentionedId)} and ${formatMentionToken(addedId)}`;
    const edited = await send<ResponseBody>({
      method: "PATCH",
      path: commentPath({ alertId, commentId }),
      secret: author.secret,
      body: { body: editedBody },
    });

    expect(edited.status).toBe(200);
    expect(edited.body.body).toBe(editedBody);
    expect(edited.body.editedAt).not.toBeNull();
    expect(enqueueNotifyMock).toHaveBeenCalledExactlyOnceWith({
      commentId,
      event: ADMIN_ALERT_COMMENT_EVENTS.EDITED,
      addedMentionIds: [addedId],
    });

    enqueueNotifyMock.mockClear();
    const unchanged = await send<ResponseBody>({
      method: "PATCH",
      path: commentPath({ alertId, commentId }),
      secret: author.secret,
      body: { body: editedBody },
    });
    expect(unchanged.status).toBe(200);
    expect(enqueueNotifyMock).not.toHaveBeenCalled();

    const deleted = await send<ResponseBody>({ method: "DELETE", path: commentPath({ alertId, commentId }), secret: author.secret });
    const deletedAgain = await send<ResponseBody>({ method: "DELETE", path: commentPath({ alertId, commentId }), secret: author.secret });
    const afterDelete = await send<ResponseBody>({ path: commentsPath(alertId), secret: author.secret });

    expect(deleted).toMatchObject({ status: 200, body: { id: commentId, deleted: true } });
    expect(deletedAgain.status).toBe(404);
    expect(afterDelete.body.comments).toEqual([]);
  });

  test("only the author can edit or delete, and a comment under another alert is NOT_FOUND", async () => {
    const [author, other] = await Promise.all([seedStaff(), seedStaff()]);
    const [alertId, otherAlertId] = await Promise.all([seedAlert(), seedAlert()]);
    const added = await addComment({ secret: author.secret, alertId, body: "Mine" });
    const commentId = added.body.id ?? "";

    const refusals = await Promise.all([
      send<ResponseBody>({ method: "PATCH", path: commentPath({ alertId, commentId }), secret: other.secret, body: { body: "Theirs" } }),
      send<ResponseBody>({ method: "DELETE", path: commentPath({ alertId, commentId }), secret: other.secret }),
    ]);
    const wrongAlert = await send<ResponseBody>({
      method: "PATCH",
      path: commentPath({ alertId: otherAlertId, commentId }),
      secret: author.secret,
      body: { body: "Moved" },
    });

    for (const refusal of refusals) {
      expect(refusal.status).toBe(403);
      expect(refusal.body.code).toBe("FORBIDDEN");
    }
    expect(wrongAlert.status).toBe(404);
    const [stored] = await db.select().from(adminAlertCommentTable).where(eq(adminAlertCommentTable.id, commentId));
    expect(stored).toMatchObject({ body: "Mine", editedAt: null });
  });

  test("a comment can mention only live admins, at most the cap, and an edit keeps a mention of a demoted admin", async () => {
    const author = await seedStaff();
    const [userId, bannedAdminId, demotedId] = await Promise.all([
      seedUser({ role: ROLES_ENUM.USER }),
      seedUser({ bannedAt: new Date() }),
      seedUser(),
    ]);
    const alertId = await seedAlert();
    const tooMany = Array.from({ length: ADMIN_ALERT_COMMENT_MENTIONS_MAX + 1 }, (_, index) => formatMentionToken(`usr_cap${index}`));

    const refusals = await Promise.all([
      addComment({ secret: author.secret, alertId, body: `Hi ${formatMentionToken(userId)}` }),
      addComment({ secret: author.secret, alertId, body: `Hi ${formatMentionToken(bannedAdminId)}` }),
      addComment({ secret: author.secret, alertId, body: tooMany.join(" ") }),
    ]);

    for (const refusal of refusals) {
      expect(refusal.status).toBe(400);
      expect(refusal.body.code).toBe("BAD_REQUEST");
    }
    expect(refusals[0]?.body.detail).toContain(formatMentionToken(userId));
    expect(await db.select().from(adminAlertCommentTable).where(eq(adminAlertCommentTable.alertId, alertId))).toEqual([]);

    const added = await addComment({ secret: author.secret, alertId, body: `Hi ${formatMentionToken(demotedId)}` });
    expect(added.status).toBe(200);
    await db.update(userTable).set({ role: ROLES_ENUM.USER }).where(eq(userTable.id, demotedId));

    const edited = await send<ResponseBody>({
      method: "PATCH",
      path: commentPath({ alertId, commentId: added.body.id ?? "" }),
      secret: author.secret,
      body: { body: `Hello ${formatMentionToken(demotedId)}` },
    });

    expect(edited.status).toBe(200);
    // The token stays in the body, and the former admin is no longer a named mention.
    expect(edited.body.body).toContain(formatMentionToken(demotedId));
    expect(edited.body.mentions).toEqual([]);
    expect((await listMentionableAdmins()).map(({ id }) => id)).not.toContain(demotedId);
  });

  test("an alert holds at most the comment cap, and a comment on an unknown alert is NOT_FOUND", async () => {
    const author = await seedStaff();
    const alertId = await seedAlert();
    const rows = Array.from({ length: ADMIN_ALERT_COMMENTS_PER_ALERT_MAX }, () => ({
      alertId,
      userId: author.userId,
      body: "Seeded",
      mentionedUserIds: [],
    }));
    // D1 binds at most 100 parameters to one statement.
    const [first, ...rest] = Array.from({ length: rows.length / 10 }, (_, index) =>
      db.insert(adminAlertCommentTable).values(rows.slice(index * 10, index * 10 + 10)));
    if (first) {
      await db.batch([first, ...rest]);
    }

    const full = await addComment({ secret: author.secret, alertId, body: "One more" });
    const unknown = await addComment({ secret: author.secret, alertId: uid("aal"), body: "Nowhere" });

    expect(full.status).toBe(409);
    expect(full.body.code).toBe("CONFLICT");
    expect(unknown.status).toBe(404);
    const stored = await db.select({ id: adminAlertCommentTable.id }).from(adminAlertCommentTable).where(eq(adminAlertCommentTable.alertId, alertId));
    expect(stored).toHaveLength(ADMIN_ALERT_COMMENTS_PER_ALERT_MAX);
    expect(enqueueNotifyMock).not.toHaveBeenCalled();
  });

  test("a read key reads but cannot write, a write key cannot read, and an ingest key or a non-admin gets nothing", async () => {
    const [reader, writer, ingest, broad] = await Promise.all([
      seedStaff([READ_SCOPE]),
      seedStaff([WRITE_SCOPE]),
      seedStaff([INGEST_SCOPE]),
      seedStaff(["admin:read", "admin:write"]),
    ]);
    const nonAdminId = await seedUser({ role: ROLES_ENUM.USER });
    const nonAdmin = { secret: (await seedKey({ userId: nonAdminId, scopes: [READ_SCOPE, WRITE_SCOPE] })).secret };
    const alertId = await seedAlert();
    const written = await addComment({ secret: writer.secret, alertId, body: "From the writer" });
    const commentId = written.body.id ?? "";
    const getAlertPath = pathFor({ operationId: "adminGetAlert", params: { alertId } });

    expect(written.status).toBe(200);
    expect((await send<ResponseBody>({ path: commentsPath(alertId), secret: reader.secret })).status).toBe(200);
    expect((await send<ResponseBody>({ path: getAlertPath, secret: reader.secret })).status).toBe(200);

    const refusals = await Promise.all([
      addComment({ secret: reader.secret, alertId, body: "No" }),
      send<ResponseBody>({ path: commentsPath(alertId), secret: writer.secret }),
      ...[ingest, broad, nonAdmin].flatMap(({ secret }) => [
        send<ResponseBody>({ path: getAlertPath, secret }),
        send<ResponseBody>({ path: commentsPath(alertId), secret }),
        addComment({ secret, alertId, body: "No" }),
        send<ResponseBody>({ method: "PATCH", path: commentPath({ alertId, commentId }), secret, body: { body: "No" } }),
        send<ResponseBody>({ method: "DELETE", path: commentPath({ alertId, commentId }), secret }),
      ]),
    ]);

    for (const refusal of refusals) {
      expect(refusal.status).toBe(403);
      expect(refusal.body.code).toBe("FORBIDDEN");
    }
    const stored = await db.select().from(adminAlertCommentTable).where(eq(adminAlertCommentTable.alertId, alertId));
    expect(stored.map(({ body }) => body)).toEqual(["From the writer"]);
  });
});

describe("processAdminAlertCommentNotifyJob", () => {
  test("a new comment notifies the mentioned admins and earlier commenters by their switches, never the author", async () => {
    const [authorId, mentionedId, commenterId, quietCommenterId, demotedCommenterId, bystanderId] = await Promise.all(
      Array.from({ length: 6 }, () => seedUser()),
    );
    const alertId = await seedAlert();
    const earlier = new Date(Date.now() - DAY_IN_MS);
    await db.insert(adminAlertCommentTable).values([commenterId, quietCommenterId, demotedCommenterId].map((userId) => ({
      alertId,
      userId,
      body: "Earlier",
      mentionedUserIds: [],
      createdAt: earlier,
    })));
    await db.update(userTable).set({ role: ROLES_ENUM.USER }).where(eq(userTable.id, demotedCommenterId));
    const [mentionedDevice, commenterDevice] = await Promise.all([
      seedDevice({ userId: mentionedId }),
      seedDevice({ userId: commenterId, commentsEnabled: true }),
      seedDevice({ userId: quietCommenterId, commentsEnabled: false }),
      seedDevice({ userId: authorId }),
      seedDevice({ userId: demotedCommenterId }),
      seedDevice({ userId: bystanderId }),
    ]);
    await db.insert(adminNotificationPreferenceTable).values([
      { userId: quietCommenterId, emailErrorsEnabled: false, emailCommentsEnabled: true },
      { userId: commenterId, emailErrorsEnabled: true, emailCommentsEnabled: null },
      { userId: demotedCommenterId, emailErrorsEnabled: false, emailCommentsEnabled: true },
    ]);
    const secretText = "the secret comment text";
    const comment = await addAdminAlertComment({
      alertId,
      authorId,
      body: `${secretText} ${formatMentionToken(mentionedId)} ${formatMentionToken(authorId)}`,
    });

    await processAdminAlertCommentNotifyJob({
      commentId: comment.id,
      event: ADMIN_ALERT_COMMENT_EVENTS.CREATED,
      addedMentionIds: [],
      deliveryVersion: DELIVERY_VERSION,
    });

    expect(sentEndpoints().toSorted()).toEqual([mentionedDevice, commenterDevice].toSorted());
    const payloads = sendWebPushMock.mock.calls.map(([params]) => params.payload);
    for (const payload of payloads) {
      expect(payload.url).toBe(selectAdminAlertPath(alertId));
      expect(payload.tag).toBe(comment.id);
      expect(JSON.stringify(payload)).not.toContain(secretText);
    }
    const mentionedPayload = sendWebPushMock.mock.calls.find(([params]) => params.subscription.endpoint === mentionedDevice)?.[0].payload;
    const commenterPayload = sendWebPushMock.mock.calls.find(([params]) => params.subscription.endpoint === commenterDevice)?.[0].payload;
    expect(mentionedPayload?.title).not.toBe(commenterPayload?.title);

    expect(sendCommentEmailsMock).toHaveBeenCalledOnce();
    const emailCall = sendCommentEmailsMock.mock.calls[0]?.[0];
    expect(emailCall?.alertId).toBe(alertId);
    expect(emailCall?.recipients.map(({ userId }) => userId)).toEqual([quietCommenterId]);
    expect(JSON.stringify(emailCall)).not.toContain(secretText);
  });

  test("an edit notifies only the added mentions that the comment still has", async () => {
    const [authorId, firstId, addedId, removedId] = await Promise.all(Array.from({ length: 4 }, () => seedUser()));
    const alertId = await seedAlert();
    const [, addedDevice] = await Promise.all([
      seedDevice({ userId: firstId }),
      seedDevice({ userId: addedId }),
      seedDevice({ userId: removedId }),
    ]);
    const comment = await addAdminAlertComment({ alertId, authorId, body: `Hi ${formatMentionToken(firstId)}` });
    await editAdminAlertComment({
      alertId,
      commentId: comment.id,
      authorId,
      body: `Hi ${formatMentionToken(firstId)} ${formatMentionToken(addedId)}`,
    });

    await processAdminAlertCommentNotifyJob({
      commentId: comment.id,
      event: ADMIN_ALERT_COMMENT_EVENTS.EDITED,
      // `removedId` was added by an earlier edit and removed by a later one.
      addedMentionIds: [addedId, removedId],
      deliveryVersion: DELIVERY_VERSION,
    });

    expect(sentEndpoints()).toEqual([addedDevice]);
  });

  test("a retry after every send failed keeps the email keys, so the email job sends each email once", async () => {
    const [authorId, mentionedId] = await Promise.all([seedUser(), seedUser()]);
    const alertId = await seedAlert();
    await seedDevice({ userId: mentionedId, path: "transient" });
    await db.insert(adminNotificationPreferenceTable).values({ userId: mentionedId, emailErrorsEnabled: false, emailCommentsEnabled: true });
    const comment = await addAdminAlertComment({ alertId, authorId, body: formatMentionToken(mentionedId) });
    const job = {
      commentId: comment.id,
      event: ADMIN_ALERT_COMMENT_EVENTS.CREATED,
      addedMentionIds: [],
      deliveryVersion: DELIVERY_VERSION,
    };

    await expect(processAdminAlertCommentNotifyJob(job)).rejects.toThrow();
    await expect(processAdminAlertCommentNotifyJob(job)).rejects.toThrow();

    const keys = sendCommentEmailsMock.mock.calls.map(([params]) => params.recipients.map(({ dedupeKey }) => dedupeKey));
    expect(keys).toHaveLength(2);
    expect(keys[0]).toHaveLength(1);
    expect(keys[1]).toEqual(keys[0]);

    // One device that gets the push: no retry.
    await seedDevice({ userId: mentionedId });
    await expect(processAdminAlertCommentNotifyJob(job)).resolves.toBeUndefined();
  });

  test("a deleted comment or a purged alert sends nothing", async () => {
    const [authorId, mentionedId] = await Promise.all([seedUser(), seedUser()]);
    await seedDevice({ userId: mentionedId });
    const [deletedAlertId, purgedAlertId] = await Promise.all([seedAlert(), seedAlert()]);
    const [deleted, orphaned] = await Promise.all([
      addAdminAlertComment({ alertId: deletedAlertId, authorId, body: formatMentionToken(mentionedId) }),
      addAdminAlertComment({ alertId: purgedAlertId, authorId, body: formatMentionToken(mentionedId) }),
    ]);
    await db.delete(adminAlertCommentTable).where(eq(adminAlertCommentTable.id, deleted.id));
    await db.delete(adminAlertTable).where(eq(adminAlertTable.id, purgedAlertId));

    for (const commentId of [deleted.id, orphaned.id]) {
      await processAdminAlertCommentNotifyJob({
        commentId,
        event: ADMIN_ALERT_COMMENT_EVENTS.CREATED,
        addedMentionIds: [],
        deliveryVersion: DELIVERY_VERSION,
      });
    }

    expect(sendWebPushMock).not.toHaveBeenCalled();
    expect(sendCommentEmailsMock).not.toHaveBeenCalled();
  });
});

describe("purgeExpiredAdminAlerts", () => {
  test("deletes the comments of each purged alert with it, and keeps the comments of a kept alert", async () => {
    const authorId = await seedUser();
    const [expiredId, keptId] = await Promise.all([seedAlert(), seedAlert()]);
    const now = new Date();
    await db.update(adminAlertTable).set({
      readAt: now,
      lastSeenAt: new Date(now.getTime() - (READ_ADMIN_ALERT_RETENTION_DAYS + 1) * DAY_IN_MS),
    }).where(eq(adminAlertTable.id, expiredId));
    await db.insert(adminAlertCommentTable).values([expiredId, expiredId, keptId].map((alertId) => ({
      alertId,
      userId: authorId,
      body: "Note",
      mentionedUserIds: [],
    })));

    await expect(purgeExpiredAdminAlerts(now)).resolves.toBeGreaterThanOrEqual(1);

    const alerts = await db.select({ id: adminAlertTable.id }).from(adminAlertTable).where(inArray(adminAlertTable.id, [expiredId, keptId]));
    const comments = await db
      .select({ alertId: adminAlertCommentTable.alertId })
      .from(adminAlertCommentTable)
      .where(inArray(adminAlertCommentTable.alertId, [expiredId, keptId]));
    expect(alerts.map(({ id }) => id)).toEqual([keptId]);
    expect(comments.map(({ alertId }) => alertId)).toEqual([keptId]);
  });
});
