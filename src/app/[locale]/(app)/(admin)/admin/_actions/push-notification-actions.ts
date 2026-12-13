"use server";

import { revalidatePath } from "next/cache";

import { ADMIN_NOTIFICATIONS_PATH } from "@/constants";
import {
  removePushDevice,
  savePushSubscription,
  sendTestPush,
  setOwnEmailPreference,
  toEditablePushSettings,
  updatePushDeviceSettings,
} from "@/lib/push/push-subscriptions";
import { actionClient } from "@/lib/safe-action";
import {
  pushSubscriptionIdSchema,
  savePushSubscriptionSchema,
  updateAdminEmailPreferenceSchema,
  updatePushDeviceSettingsSchema,
} from "@/schemas/admin-notifications.schema";

// Each service calls `requireAdmin` and acts only on the devices of the current admin, so the
// check lives with the rule it protects, as in `admin-api-key-actions.ts`.

export const savePushSubscriptionAction = actionClient
  .metadata({ actionName: "savePushSubscriptionAction" })
  .inputSchema(savePushSubscriptionSchema)
  .action(async ({ parsedInput: input }) => {
    const device = await savePushSubscription(input);

    revalidatePath(ADMIN_NOTIFICATIONS_PATH);

    return { subscriptionId: device.id };
  });

export const updatePushDeviceSettingsAction = actionClient
  .metadata({ actionName: "updatePushDeviceSettingsAction" })
  .inputSchema(updatePushDeviceSettingsSchema)
  .action(async ({ parsedInput: input }) => {
    const device = await updatePushDeviceSettings(input);

    revalidatePath(ADMIN_NOTIFICATIONS_PATH);

    // The stored settings, also the changes from another tab, so the page shows them.
    return toEditablePushSettings(device);
  });

export const removePushDeviceAction = actionClient
  .metadata({ actionName: "removePushDeviceAction" })
  .inputSchema(pushSubscriptionIdSchema)
  .action(async ({ parsedInput: input }) => {
    await removePushDevice(input);

    revalidatePath(ADMIN_NOTIFICATIONS_PATH);

    return { subscriptionId: input.subscriptionId };
  });

export const sendTestPushAction = actionClient
  .metadata({ actionName: "sendTestPushAction" })
  .inputSchema(pushSubscriptionIdSchema)
  .action(async ({ parsedInput: input }) => {
    await sendTestPush(input);

    revalidatePath(ADMIN_NOTIFICATIONS_PATH);

    return { subscriptionId: input.subscriptionId };
  });

export const updateAdminEmailPreferenceAction = actionClient
  .metadata({ actionName: "updateAdminEmailPreferenceAction" })
  .inputSchema(updateAdminEmailPreferenceSchema)
  .action(async ({ parsedInput: input }) => {
    const preference = await setOwnEmailPreference(input);

    revalidatePath(ADMIN_NOTIFICATIONS_PATH);

    return preference;
  });
