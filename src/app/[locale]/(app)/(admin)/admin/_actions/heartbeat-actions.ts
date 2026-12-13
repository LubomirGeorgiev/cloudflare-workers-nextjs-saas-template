"use server";

import { revalidatePath } from "next/cache";

import { ADMIN_HEARTBEATS_PATH } from "@/constants";
import {
  createHeartbeatCheck,
  deleteHeartbeatCheck,
  setHeartbeatCheckPaused,
  updateHeartbeatCheck,
} from "@/lib/heartbeats/heartbeat-checks";
import { actionClient } from "@/lib/safe-action";
import {
  createHeartbeatCheckSchema,
  heartbeatCheckIdSchema,
  setHeartbeatCheckPausedSchema,
  updateHeartbeatCheckSchema,
} from "@/schemas/admin-heartbeats.schema";

// Each service function checks the admin role itself (`heartbeat-checks.ts`).

export const createHeartbeatCheckAction = actionClient
  .metadata({ actionName: "createHeartbeatCheckAction" })
  .inputSchema(createHeartbeatCheckSchema)
  .action(async ({ parsedInput: input }) => {
    const created = await createHeartbeatCheck(input);

    revalidatePath(ADMIN_HEARTBEATS_PATH);

    return created;
  });

export const updateHeartbeatCheckAction = actionClient
  .metadata({ actionName: "updateHeartbeatCheckAction" })
  .inputSchema(updateHeartbeatCheckSchema)
  .action(async ({ parsedInput: input }) => {
    await updateHeartbeatCheck(input);

    revalidatePath(ADMIN_HEARTBEATS_PATH);

    return { checkId: input.checkId };
  });

export const setHeartbeatCheckPausedAction = actionClient
  .metadata({ actionName: "setHeartbeatCheckPausedAction" })
  .inputSchema(setHeartbeatCheckPausedSchema)
  .action(async ({ parsedInput: input }) => {
    await setHeartbeatCheckPaused(input);

    revalidatePath(ADMIN_HEARTBEATS_PATH);

    return { checkId: input.checkId };
  });

export const deleteHeartbeatCheckAction = actionClient
  .metadata({ actionName: "deleteHeartbeatCheckAction" })
  .inputSchema(heartbeatCheckIdSchema)
  .action(async ({ parsedInput: input }) => {
    await deleteHeartbeatCheck(input);

    revalidatePath(ADMIN_HEARTBEATS_PATH);

    return { checkId: input.checkId };
  });
