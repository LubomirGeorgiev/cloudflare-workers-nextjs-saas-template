import "server-only";

import { and, asc, count, eq, inArray, lt, ne, sql, type SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";

import { ADMIN_NOTIFICATIONS_PATH } from "@/constants";
import { getDB } from "@/db";
import {
  adminNotificationPreferenceTable,
  adminPushDeviceSettingTable,
  pushSubscriptionTable,
  userTable,
} from "@/db/schema";
import { ActionError } from "@/lib/action-error";
import { ADMIN_ALERT_SEVERITIES, isAdminAlertKind, type AdminAlertKind } from "@/lib/admin-alerts/alert-kinds";
import {
  PUSH_CHANNELS,
  PUSH_SEVERITY_LEVELS,
  shouldPushCommentToDevice,
  type AlertPushPayload,
  type PushDeviceSettings,
} from "@/lib/push/push-rules";
import { hasCommentEmailOptIn } from "@/lib/push/alert-email-recipients";
import { storePushResults } from "@/lib/push/push-delivery";
import { isWebPushConfigured, listMissingWebPushEnvVars, sendWebPush } from "@/lib/push/web-push";
import type {
  PushSubscriptionIdSchema,
  SavePushSubscriptionSchema,
  UpdateAdminEmailPreferenceSchema,
  UpdatePushDeviceSettingsSchema,
} from "@/schemas/admin-notifications.schema";
import { requireAdmin } from "@/utils/auth";
import { insertSelectValue } from "@/utils/insert-select-value";

// The most devices one admin can have. Each alert costs one signed request per device.
export const PUSH_DEVICES_PER_ADMIN_MAX = 20;
// A test that the push service cannot deliver in this time is of no use.
const TEST_PUSH_TTL_SECONDS = 60;
const TEST_PUSH_TAG_PREFIX = "push_test_";
// A new device gets every alert. The admin narrows it on the settings page.
const NEW_DEVICE_SETTINGS = {
  severityLevel: PUSH_SEVERITY_LEVELS.ALL,
  internalEnabled: true,
  externalEnabled: true,
  disabledKinds: [],
} as const satisfies PushDeviceSettings;

const deviceColumns = {
  id: pushSubscriptionTable.id,
  endpoint: pushSubscriptionTable.endpoint,
  deviceName: pushSubscriptionTable.deviceName,
  severityLevel: adminPushDeviceSettingTable.severityLevel,
  internalEnabled: adminPushDeviceSettingTable.internalEnabled,
  externalEnabled: adminPushDeviceSettingTable.externalEnabled,
  disabledKinds: adminPushDeviceSettingTable.disabledKinds,
  commentsEnabled: adminPushDeviceSettingTable.commentsEnabled,
  lastSuccessAt: pushSubscriptionTable.lastSuccessAt,
  lastFailureAt: pushSubscriptionTable.lastFailureAt,
  createdAt: pushSubscriptionTable.createdAt,
};

/**
 * Saves the push subscription of this browser for the current admin. The browser owns the endpoint,
 * so an endpoint that another user saved moves to the current admin, with new settings.
 */
export async function savePushSubscription(input: SavePushSubscriptionSchema): Promise<PushDevice> {
  const session = await requireAdmin();
  const userId = session.userId;
  const db = getDB();
  const now = new Date();
  const otherDevices = db
    .select({ total: count() })
    .from(pushSubscriptionTable)
    .where(and(adminDevicesOf(userId), ne(pushSubscriptionTable.endpoint, input.endpoint)));

  // The cap is in the statement: the SELECT gives the one row only below the cap, so two
  // concurrent saves cannot both pass it. An INSERT ... SELECT skips the schema defaults.
  const saveDevice = db
    .insert(pushSubscriptionTable)
    .select(db
      .select({
        id: insertSelectValue({ column: pushSubscriptionTable.id, value: pushSubscriptionTable.id.defaultFn?.() }),
        createdAt: insertSelectValue({ column: pushSubscriptionTable.createdAt, value: now }),
        updatedAt: insertSelectValue({ column: pushSubscriptionTable.updatedAt, value: now }),
        updateCounter: insertSelectValue({ column: pushSubscriptionTable.updateCounter, value: 0 }),
        userId: insertSelectValue({ column: pushSubscriptionTable.userId, value: userId }),
        channel: insertSelectValue({ column: pushSubscriptionTable.channel, value: PUSH_CHANNELS.ADMIN }),
        endpoint: insertSelectValue({ column: pushSubscriptionTable.endpoint, value: input.endpoint }),
        p256dh: insertSelectValue({ column: pushSubscriptionTable.p256dh, value: input.keys.p256dh }),
        auth: insertSelectValue({ column: pushSubscriptionTable.auth, value: input.keys.auth }),
        deviceName: insertSelectValue({ column: pushSubscriptionTable.deviceName, value: input.deviceName }),
        consecutiveFailures: insertSelectValue({ column: pushSubscriptionTable.consecutiveFailures, value: 0 }),
      })
      .from(userTable)
      .where(and(eq(userTable.id, userId), lt(otherDevices, PUSH_DEVICES_PER_ADMIN_MAX))))
    .onConflictDoUpdate({
      target: pushSubscriptionTable.endpoint,
      set: {
        userId,
        // Takes over a row of any channel. Before you add another writer, guard this upsert.
        channel: PUSH_CHANNELS.ADMIN,
        p256dh: input.keys.p256dh,
        auth: input.keys.auth,
        deviceName: input.deviceName,
        lastSuccessAt: null,
        lastFailureAt: null,
        consecutiveFailures: 0,
      },
    });

  // Reads the device that the first statement saved. At the cap, the first statement saves nothing,
  // so this has no row and adds nothing.
  const saveSettings = db
    .insert(adminPushDeviceSettingTable)
    .select(db
      .select({
        id: insertSelectValue({ column: adminPushDeviceSettingTable.id, value: adminPushDeviceSettingTable.id.defaultFn?.() }),
        createdAt: insertSelectValue({ column: adminPushDeviceSettingTable.createdAt, value: now }),
        updatedAt: insertSelectValue({ column: adminPushDeviceSettingTable.updatedAt, value: now }),
        updateCounter: insertSelectValue({ column: adminPushDeviceSettingTable.updateCounter, value: 0 }),
        pushSubscriptionId: sql`${pushSubscriptionTable.id}`.as(adminPushDeviceSettingTable.pushSubscriptionId.name),
        userId: sql`${pushSubscriptionTable.userId}`.as(adminPushDeviceSettingTable.userId.name),
        severityLevel: insertSelectValue({ column: adminPushDeviceSettingTable.severityLevel, value: NEW_DEVICE_SETTINGS.severityLevel }),
        internalEnabled: insertSelectValue({ column: adminPushDeviceSettingTable.internalEnabled, value: NEW_DEVICE_SETTINGS.internalEnabled }),
        externalEnabled: insertSelectValue({ column: adminPushDeviceSettingTable.externalEnabled, value: NEW_DEVICE_SETTINGS.externalEnabled }),
        disabledKinds: insertSelectValue({ column: adminPushDeviceSettingTable.disabledKinds, value: [...NEW_DEVICE_SETTINGS.disabledKinds] }),
      })
      .from(pushSubscriptionTable)
      .where(and(adminDevicesOf(userId), eq(pushSubscriptionTable.endpoint, input.endpoint))))
    .onConflictDoUpdate({
      target: adminPushDeviceSettingTable.pushSubscriptionId,
      set: {
        userId,
        // The same admin keeps the settings. A device that moves from another user starts again.
        severityLevel: keepForSameUser(adminPushDeviceSettingTable.severityLevel),
        internalEnabled: keepForSameUser(adminPushDeviceSettingTable.internalEnabled),
        externalEnabled: keepForSameUser(adminPushDeviceSettingTable.externalEnabled),
        disabledKinds: keepForSameUser(adminPushDeviceSettingTable.disabledKinds),
        // The insert binds no value, so a device that moves gets null: comments on.
        commentsEnabled: keepForSameUser(adminPushDeviceSettingTable.commentsEnabled),
      },
    });

  // One batch: a device never exists without its settings.
  const [, , [device]] = await db.batch([
    saveDevice,
    saveSettings,
    selectAdminDevices({ where: and(adminDevicesOf(userId), eq(pushSubscriptionTable.endpoint, input.endpoint)) }),
  ]);

  if (!device) {
    throw new ActionError(
      "CONFLICT",
      `You have ${PUSH_DEVICES_PER_ADMIN_MAX} devices. Remove one before you add this device.`,
    );
  }

  return device;
}

/** The devices of the current admin, oldest first. The keys stay on the server. */
export async function listOwnPushDevices(): Promise<PushDevice[]> {
  const session = await requireAdmin();

  return selectAdminDevices({ where: adminDevicesOf(session.userId) })
    .orderBy(asc(pushSubscriptionTable.createdAt), asc(pushSubscriptionTable.id));
}

/** Changes only the fields in the patch, so an edit in one tab keeps the edits of another tab. */
export async function updatePushDeviceSettings({
  subscriptionId,
  kindChange,
  deviceName,
  ...settings
}: UpdatePushDeviceSettingsSchema): Promise<PushDevice> {
  const session = await requireAdmin();
  const db = getDB();
  const now = new Date();
  const device = ownDevice({ subscriptionId, userId: session.userId });

  // Each update also sets `updatedAt`, so a patch that leaves one table out is still a valid update.
  const [, , [updated]] = await db.batch([
    db.update(pushSubscriptionTable).set({ deviceName, updatedAt: now }).where(device),
    db
      .update(adminPushDeviceSettingTable)
      .set({ ...settings, disabledKinds: kindChange ? changeDisabledKind(kindChange) : undefined, updatedAt: now })
      .where(inArray(
        adminPushDeviceSettingTable.pushSubscriptionId,
        db.select({ id: pushSubscriptionTable.id }).from(pushSubscriptionTable).where(device),
      )),
    selectAdminDevices({ where: device }),
  ]);

  if (!updated) {
    throw deviceNotFound();
  }

  return updated;
}

/** The device row goes, and the database deletes its settings with it. */
export async function removePushDevice({ subscriptionId }: PushSubscriptionIdSchema): Promise<void> {
  const session = await requireAdmin();

  const removed = await getDB()
    .delete(pushSubscriptionTable)
    .where(ownDevice({ subscriptionId, userId: session.userId }))
    .returning({ id: pushSubscriptionTable.id });

  if (removed.length === 0) {
    throw deviceNotFound();
  }
}

/** Sends a test notification to one device of the current admin, past its settings. */
export async function sendTestPush({ subscriptionId }: PushSubscriptionIdSchema): Promise<void> {
  const session = await requireAdmin();

  if (!isWebPushConfigured()) {
    throw new ActionError(
      "PRECONDITION_FAILED",
      `Web Push is not set up on this deployment. Set ${listMissingWebPushEnvVars().join(", ")}.`,
    );
  }

  const [subscription] = await getDB()
    .select({
      endpoint: pushSubscriptionTable.endpoint,
      p256dh: pushSubscriptionTable.p256dh,
      auth: pushSubscriptionTable.auth,
    })
    .from(pushSubscriptionTable)
    .where(ownDevice({ subscriptionId, userId: session.userId }));

  if (!subscription) {
    throw deviceNotFound();
  }

  const result = await sendWebPush({
    subscription,
    payload: buildTestPushPayload({ subscriptionId }),
    ttlSeconds: TEST_PUSH_TTL_SECONDS,
  });

  // The same store as the alert pushes: it records the time, and it deletes a gone device. The
  // owner filter keeps a device that another admin saved during the send.
  await storePushResults({
    sends: [{ deviceId: subscriptionId, result }],
    now: new Date(),
    onlyWhere: ownDevice({ subscriptionId, userId: session.userId }),
  });

  if (result.ok) {
    return;
  }

  if (result.gone) {
    throw new ActionError(
      "NOT_FOUND",
      "The push service no longer knows this device. Enable push on the device again.",
    );
  }

  throw new ActionError("SERVICE_UNAVAILABLE", `The push service refused the test (status ${result.status}).`);
}

/** No row means that both emails are off. */
export async function getOwnEmailPreference(): Promise<AdminEmailPreference> {
  const session = await requireAdmin();
  const row = await getDB().query.adminNotificationPreferenceTable.findFirst({
    where: { userId: session.userId },
    columns: { emailErrorsEnabled: true, emailCommentsEnabled: true },
  });

  return toEmailPreference(row ?? null);
}

/** Changes only the switches in the patch, so a save of one switch keeps the other. */
export async function setOwnEmailPreference({
  emailErrorsEnabled,
  emailCommentsEnabled,
}: UpdateAdminEmailPreferenceSchema): Promise<AdminEmailPreference> {
  const session = await requireAdmin();

  const [row] = await getDB()
    .insert(adminNotificationPreferenceTable)
    .values({ userId: session.userId, emailErrorsEnabled: emailErrorsEnabled ?? false, emailCommentsEnabled })
    .onConflictDoUpdate({
      target: adminNotificationPreferenceTable.userId,
      set: { emailErrorsEnabled, emailCommentsEnabled },
    })
    .returning({
      emailErrorsEnabled: adminNotificationPreferenceTable.emailErrorsEnabled,
      emailCommentsEnabled: adminNotificationPreferenceTable.emailCommentsEnabled,
    });

  return toEmailPreference(row ?? null);
}

/** The settings that the page edits. A kind that the registry no longer has is left out. */
export function toEditablePushSettings(device: PushDevice): EditablePushSettings {
  return {
    deviceName: device.deviceName,
    severityLevel: device.severityLevel,
    internalEnabled: device.internalEnabled,
    externalEnabled: device.externalEnabled,
    disabledKinds: device.disabledKinds.filter(isAdminAlertKind),
    commentsEnabled: shouldPushCommentToDevice(device),
  };
}

/** The test notification. It opens the settings page, and its tag never replaces an alert. */
export function buildTestPushPayload({ subscriptionId }: { subscriptionId: string }): AlertPushPayload {
  return {
    title: "Test notification",
    body: "Push notifications work on this device.",
    url: ADMIN_NOTIFICATIONS_PATH,
    tag: `${TEST_PUSH_TAG_PREFIX}${subscriptionId}`,
    severity: ADMIN_ALERT_SEVERITIES.WARNING,
  };
}

function ownDevice({ subscriptionId, userId }: { subscriptionId: string; userId: string }): SQL | undefined {
  return and(eq(pushSubscriptionTable.id, subscriptionId), adminDevicesOf(userId));
}

function adminDevicesOf(userId: string): SQL | undefined {
  return and(eq(pushSubscriptionTable.userId, userId), eq(pushSubscriptionTable.channel, PUSH_CHANNELS.ADMIN));
}

function selectAdminDevices({ where }: { where: SQL | undefined }) {
  return getDB()
    .select(deviceColumns)
    .from(pushSubscriptionTable)
    .innerJoin(adminPushDeviceSettingTable, eq(adminPushDeviceSettingTable.pushSubscriptionId, pushSubscriptionTable.id))
    .where(where);
}

// Reads the row before the update, so the CASE sees the old owner.
function keepForSameUser(column: SQLiteColumn): SQL {
  return sql`CASE WHEN ${adminPushDeviceSettingTable.userId} = excluded.${sql.identifier("userId")} THEN ${column} ELSE excluded.${sql.identifier(column.name)} END`;
}

// The change is computed in SQL from the stored list, so two tabs that change two kinds both win.
function changeDisabledKind({ kind, enabled }: { kind: AdminAlertKind; enabled: boolean }): SQL {
  const otherKinds = sql`select value from json_each(${adminPushDeviceSettingTable.disabledKinds}) where value <> ${kind}`;

  return enabled
    ? sql`(select json_group_array(value) from (${otherKinds}))`
    : sql`(select json_group_array(value) from (${otherKinds} union all select ${kind}))`;
}

function toEmailPreference(
  row: { emailErrorsEnabled: boolean; emailCommentsEnabled: boolean | null } | null,
): AdminEmailPreference {
  return {
    emailErrorsEnabled: row?.emailErrorsEnabled ?? false,
    emailCommentsEnabled: hasCommentEmailOptIn(row),
  };
}

function deviceNotFound(): ActionError {
  return new ActionError("NOT_FOUND", "Device not found");
}

export interface EditablePushSettings extends PushDeviceSettings {
  deviceName: string;
  disabledKinds: AdminAlertKind[];
  /** The "Comments and mentions" switch. */
  commentsEnabled: boolean;
}

interface AdminEmailPreference {
  /** "Email me about error alerts". */
  emailErrorsEnabled: boolean;
  /** "Email me about comments and mentions". */
  emailCommentsEnabled: boolean;
}

export interface PushDevice extends PushDeviceSettings {
  id: string;
  endpoint: string;
  deviceName: string;
  /** Null is on (`shouldPushCommentToDevice`). */
  commentsEnabled: boolean | null;
  lastSuccessAt: Date | null;
  lastFailureAt: Date | null;
  createdAt: Date;
}
