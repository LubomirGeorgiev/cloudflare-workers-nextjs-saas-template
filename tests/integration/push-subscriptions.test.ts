/// <reference types="@cloudflare/vitest-plugin/types" />

// The push device rules that only real D1 can show: the upsert that moves an endpoint to the
// browser's current admin, the per-admin cap, ownership on every write, and the demotion cleanup.
// `requireAdmin` reads cookies that do not exist in the Workers pool, so the session is injected.

import { beforeEach, describe, expect, test, vi } from "vitest";

const { authState } = vi.hoisted(() => {
  const authState: { current: unknown } = { current: null };

  return { authState };
});

vi.mock("@/utils/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/auth")>()),
  requireAdmin: async () => authState.current,
}));

vi.mock("@/utils/kv-session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/kv-session")>()),
  updateAllSessionsOfUser: async () => undefined,
}));

import { ROLES_ENUM } from "@/app/enums";
import { getDB } from "@/db";
import { pushSubscriptionTable, userTable } from "@/db/schema";
import { setUserRole } from "@/lib/admin/users";
import { PUSH_CHANNELS, PUSH_SEVERITY_LEVELS } from "@/lib/push/push-rules";
import {
  getOwnEmailPreference,
  listOwnPushDevices,
  PUSH_DEVICES_PER_ADMIN_MAX,
  removePushDevice,
  savePushSubscription,
  setOwnEmailPreference,
  updatePushDeviceSettings,
} from "@/lib/push/push-subscriptions";
import { seedAdminPushDevice } from "./helpers/admin-push-device";

const db = getDB();
// Shapes that `savePushSubscriptionSchema` accepts; the service trusts its parsed input.
const P256DH = "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM";
const AUTH = "tBHItJI5svbpez7KI4CCXg";

let seq = 0;

function uid(prefix: string): string {
  seq += 1;
  return `${prefix}_${Date.now().toString(36)}_${seq}`;
}

function endpointFor(name: string): string {
  return `https://fcm.googleapis.com/fcm/send/${name}`;
}

// A device that another feature saved, for example a future user-facing push.
async function seedUserChannelDevice({ userId, endpoint }: { userId: string; endpoint: string }): Promise<string> {
  const [device] = await db.insert(pushSubscriptionTable).values({
    userId,
    channel: PUSH_CHANNELS.USER,
    endpoint,
    p256dh: P256DH,
    auth: AUTH,
    deviceName: "Customer device",
    consecutiveFailures: 0,
  }).returning({ id: pushSubscriptionTable.id });

  if (!device) {
    throw new Error("seed device was not stored");
  }

  return device.id;
}

async function seedAdmin(): Promise<string> {
  const userId = uid("usr");

  await db.insert(userTable).values({
    id: userId,
    email: `${userId}@example.com`,
    emailVerified: new Date(),
    role: ROLES_ENUM.ADMIN,
  });

  return userId;
}

function signIn(userId: string): void {
  authState.current = {
    id: `sess_${userId}`,
    userId,
    user: { id: userId, email: `${userId}@example.com`, emailVerified: new Date() },
  };
}

function save({ endpoint, deviceName = "Chrome on macOS" }: { endpoint: string; deviceName?: string }) {
  return savePushSubscription({ endpoint, keys: { p256dh: P256DH, auth: AUTH }, deviceName });
}

async function seedDevices({ userId, total }: { userId: string; total: number }): Promise<string[]> {
  const endpoints = Array.from({ length: total }, () => endpointFor(uid("seeded")));

  await Promise.all(endpoints.map((endpoint) => seedAdminPushDevice({ userId, endpoint, keys: { p256dh: P256DH, auth: AUTH } })));

  return endpoints;
}

beforeEach(() => {
  authState.current = null;
});

describe("savePushSubscription", () => {
  test("a new device gets every alert", async () => {
    const userId = await seedAdmin();
    signIn(userId);

    const device = await save({ endpoint: endpointFor(uid("new")) });

    expect(device).toMatchObject({
      severityLevel: PUSH_SEVERITY_LEVELS.ALL,
      internalEnabled: true,
      externalEnabled: true,
      disabledKinds: [],
    });
  });

  test("the same admin saves the same endpoint again and keeps the settings", async () => {
    const userId = await seedAdmin();
    signIn(userId);
    const endpoint = endpointFor(uid("same"));
    const device = await save({ endpoint });

    await updatePushDeviceSettings({
      subscriptionId: device.id,
      severityLevel: PUSH_SEVERITY_LEVELS.ERRORS,
      internalEnabled: false,
      commentsEnabled: false,
      kindChange: { kind: "heartbeat_recovered", enabled: false },
    });

    const again = await save({ endpoint, deviceName: "Renamed" });

    expect(again).toMatchObject({
      id: device.id,
      deviceName: "Renamed",
      severityLevel: PUSH_SEVERITY_LEVELS.ERRORS,
      internalEnabled: false,
      commentsEnabled: false,
      disabledKinds: ["heartbeat_recovered"],
    });
  });

  test("an endpoint of another admin moves to the current admin with new settings", async () => {
    const [firstAdmin, secondAdmin] = [await seedAdmin(), await seedAdmin()];
    const endpoint = endpointFor(uid("moved"));
    signIn(firstAdmin);
    const device = await save({ endpoint });
    await updatePushDeviceSettings({
      subscriptionId: device.id,
      severityLevel: PUSH_SEVERITY_LEVELS.OFF,
      internalEnabled: false,
      externalEnabled: false,
      commentsEnabled: false,
    });

    signIn(secondAdmin);
    const moved = await save({ endpoint });

    expect(moved).toMatchObject({
      severityLevel: PUSH_SEVERITY_LEVELS.ALL,
      internalEnabled: true,
      externalEnabled: true,
      // Null is the default: comment pushes on (`shouldPushCommentToDevice`).
      commentsEnabled: null,
    });
    expect(await listOwnPushDevices()).toHaveLength(1);

    signIn(firstAdmin);
    expect(await listOwnPushDevices()).toEqual([]);
  });

  test("refuses a device above the cap, but accepts the same endpoint again", async () => {
    const userId = await seedAdmin();
    signIn(userId);
    const endpoints = await seedDevices({ userId, total: PUSH_DEVICES_PER_ADMIN_MAX });

    await expect(save({ endpoint: endpointFor(uid("over")) })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(save({ endpoint: endpoints[0] })).resolves.toMatchObject({ endpoint: endpoints[0] });
  });

  test("two concurrent saves cannot both take the last free slot", async () => {
    const userId = await seedAdmin();
    signIn(userId);
    await seedDevices({ userId, total: PUSH_DEVICES_PER_ADMIN_MAX - 1 });

    const results = await Promise.allSettled([
      save({ endpoint: endpointFor(uid("race")) }),
      save({ endpoint: endpointFor(uid("race")) }),
    ]);

    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await listOwnPushDevices()).toHaveLength(PUSH_DEVICES_PER_ADMIN_MAX);
  });

  test("an endpoint of another admin does not move to an admin at the cap", async () => {
    const [owner, fullAdmin] = [await seedAdmin(), await seedAdmin()];
    const endpoint = endpointFor(uid("full"));
    signIn(owner);
    await save({ endpoint });
    await seedDevices({ userId: fullAdmin, total: PUSH_DEVICES_PER_ADMIN_MAX });

    signIn(fullAdmin);
    await expect(save({ endpoint })).rejects.toMatchObject({ code: "CONFLICT" });

    signIn(owner);
    expect(await listOwnPushDevices()).toMatchObject([{ endpoint }]);
  });
});

// Two tabs hold two stale copies of the settings. Each save sends only its own change.
describe("updatePushDeviceSettings", () => {
  test("two kind changes from two tabs both stay", async () => {
    const userId = await seedAdmin();
    signIn(userId);
    const device = await save({ endpoint: endpointFor(uid("tabs")) });

    await Promise.all([
      updatePushDeviceSettings({ subscriptionId: device.id, kindChange: { kind: "heartbeat_missed", enabled: false } }),
      updatePushDeviceSettings({ subscriptionId: device.id, kindChange: { kind: "heartbeat_recovered", enabled: false } }),
    ]);

    const [stored] = await listOwnPushDevices();
    expect([...stored.disabledKinds].sort()).toEqual(["heartbeat_missed", "heartbeat_recovered"]);
  });

  test("a rename keeps the kinds that another tab turned off", async () => {
    const userId = await seedAdmin();
    signIn(userId);
    const device = await save({ endpoint: endpointFor(uid("rename")) });
    await updatePushDeviceSettings({ subscriptionId: device.id, kindChange: { kind: "heartbeat_missed", enabled: false } });

    const renamed = await updatePushDeviceSettings({ subscriptionId: device.id, deviceName: "Work laptop" });

    expect(renamed).toMatchObject({ deviceName: "Work laptop", disabledKinds: ["heartbeat_missed"] });
  });

  test("a kind turns on and off again, and a repeated change stores it once", async () => {
    const userId = await seedAdmin();
    signIn(userId);
    const device = await save({ endpoint: endpointFor(uid("kind")) });
    const turnOff = { subscriptionId: device.id, kindChange: { kind: "heartbeat_missed", enabled: false } } as const;

    await updatePushDeviceSettings(turnOff);
    expect(await updatePushDeviceSettings(turnOff)).toMatchObject({ disabledKinds: ["heartbeat_missed"] });

    const turnedOn = await updatePushDeviceSettings({
      subscriptionId: device.id,
      kindChange: { kind: "heartbeat_missed", enabled: true },
    });
    expect(turnedOn).toMatchObject({ disabledKinds: [], severityLevel: PUSH_SEVERITY_LEVELS.ALL });
  });
});

describe("own devices only", () => {
  test("another admin cannot change or remove a device", async () => {
    const [owner, other] = [await seedAdmin(), await seedAdmin()];
    signIn(owner);
    const device = await save({ endpoint: endpointFor(uid("owned")) });

    signIn(other);
    await expect(updatePushDeviceSettings({ subscriptionId: device.id, deviceName: "Taken" }))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(removePushDevice({ subscriptionId: device.id })).rejects.toMatchObject({ code: "NOT_FOUND" });

    signIn(owner);
    expect(await listOwnPushDevices()).toMatchObject([{ id: device.id, deviceName: device.deviceName }]);

    await removePushDevice({ subscriptionId: device.id });
    expect(await listOwnPushDevices()).toEqual([]);
  });
});

describe("email preference", () => {
  test("both switches are off with no row, and each patch changes only its own switch", async () => {
    const userId = await seedAdmin();
    signIn(userId);

    expect(await getOwnEmailPreference()).toEqual({ emailErrorsEnabled: false, emailCommentsEnabled: false });

    await setOwnEmailPreference({ emailErrorsEnabled: true });
    expect(await getOwnEmailPreference()).toEqual({ emailErrorsEnabled: true, emailCommentsEnabled: false });

    await setOwnEmailPreference({ emailCommentsEnabled: true });
    expect(await getOwnEmailPreference()).toEqual({ emailErrorsEnabled: true, emailCommentsEnabled: true });

    await setOwnEmailPreference({ emailErrorsEnabled: false });
    expect(await getOwnEmailPreference()).toEqual({ emailErrorsEnabled: false, emailCommentsEnabled: true });
  });
});

describe("channels", () => {
  test("the admin page lists, changes, and removes only devices of the admin channel", async () => {
    const userId = await seedAdmin();
    signIn(userId);
    const userDeviceId = await seedUserChannelDevice({ userId, endpoint: endpointFor(uid("customer")) });
    const adminDevice = await save({ endpoint: endpointFor(uid("admin")) });

    expect((await listOwnPushDevices()).map(({ id }) => id)).toEqual([adminDevice.id]);
    await expect(removePushDevice({ subscriptionId: userDeviceId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(updatePushDeviceSettings({ subscriptionId: userDeviceId, deviceName: "Renamed" }))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("a removed device takes its admin settings with it", async () => {
    const userId = await seedAdmin();
    signIn(userId);
    const device = await save({ endpoint: endpointFor(uid("removed")) });

    await removePushDevice({ subscriptionId: device.id });

    expect(await db.query.adminPushDeviceSettingTable.findMany({
      where: { pushSubscriptionId: device.id },
      columns: { id: true },
    })).toEqual([]);
  });
});

describe("demotion", () => {
  test("deletes the admin push devices, their settings, and the email choice of the former admin", async () => {
    const userId = await seedAdmin();
    signIn(userId);
    await save({ endpoint: endpointFor(uid("demoted")) });
    await setOwnEmailPreference({ emailErrorsEnabled: true });

    const userDeviceId = await seedUserChannelDevice({ userId, endpoint: endpointFor(uid("customer")) });

    await setUserRole({ userId, role: ROLES_ENUM.USER });

    const [devices, settings, preferences] = await Promise.all([
      db.query.pushSubscriptionTable.findMany({ where: { userId }, columns: { id: true } }),
      db.query.adminPushDeviceSettingTable.findMany({ where: { userId }, columns: { id: true } }),
      db.query.adminNotificationPreferenceTable.findMany({ where: { userId }, columns: { id: true } }),
    ]);

    // The device of the user channel is not an admin notification, so it stays.
    expect({ devices, settings, preferences }).toEqual({ devices: [{ id: userDeviceId }], settings: [], preferences: [] });
  });

  test("a promotion keeps them", async () => {
    const userId = await seedAdmin();
    signIn(userId);
    await save({ endpoint: endpointFor(uid("promoted")) });

    await setUserRole({ userId, role: ROLES_ENUM.ADMIN });

    expect(await listOwnPushDevices()).toHaveLength(1);
  });
});
