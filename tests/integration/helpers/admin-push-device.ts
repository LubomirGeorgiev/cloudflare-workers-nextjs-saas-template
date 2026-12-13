import { getDB } from "@/db";
import { adminPushDeviceSettingTable, pushSubscriptionTable } from "@/db/schema";
import { PUSH_CHANNELS, PUSH_SEVERITY_LEVELS, type PushDeviceSettings } from "@/lib/push/push-rules";

/** Stores one admin push device and its settings, as `savePushSubscription` does. Returns the device id. */
export async function seedAdminPushDevice({
  userId,
  endpoint,
  keys = { p256dh: "p256dh", auth: "auth" },
  settings = {},
}: {
  userId: string;
  endpoint: string;
  keys?: { p256dh: string; auth: string };
  settings?: Partial<PushDeviceSettings> & { commentsEnabled?: boolean | null };
}): Promise<string> {
  const db = getDB();
  const [device] = await db.insert(pushSubscriptionTable).values({
    userId,
    channel: PUSH_CHANNELS.ADMIN,
    endpoint,
    ...keys,
    deviceName: "Test device",
    consecutiveFailures: 0,
  }).returning({ id: pushSubscriptionTable.id });

  if (!device) {
    throw new Error("seed device was not stored");
  }

  await db.insert(adminPushDeviceSettingTable).values({
    pushSubscriptionId: device.id,
    userId,
    severityLevel: settings.severityLevel ?? PUSH_SEVERITY_LEVELS.ALL,
    internalEnabled: settings.internalEnabled ?? true,
    externalEnabled: settings.externalEnabled ?? true,
    disabledKinds: [...(settings.disabledKinds ?? [])],
    commentsEnabled: settings.commentsEnabled ?? null,
  });

  return device.id;
}
