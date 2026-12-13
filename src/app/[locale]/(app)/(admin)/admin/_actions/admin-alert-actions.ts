"use server";

import { revalidatePath } from "next/cache";

import { ADMIN_ALERTS_PATH } from "@/constants";
import { ActionError } from "@/lib/action-error";
import { markAdminAlertRead, markAllAdminAlertsRead } from "@/lib/admin-alerts/admin-alerts";
import { MARK_ADMIN_ALERT_READ_RESULTS } from "@/lib/admin-alerts/alert-rules";
import { actionClient } from "@/lib/safe-action";
import { markAdminAlertReadSchema, markAllAdminAlertsReadSchema } from "@/schemas/admin-alerts.schema";
import { requireAdmin } from "@/utils/auth";

// A changed count is a result, not an error, so the page can show the new occurrence.
export const markAdminAlertReadAction = actionClient
  .metadata({ actionName: "markAdminAlertReadAction" })
  .inputSchema(markAdminAlertReadSchema)
  .action(async ({ parsedInput: input }) => {
    const session = await requireAdmin();
    const result = await markAdminAlertRead({
      alertId: input.alertId,
      count: input.count,
      userId: session.userId,
    });

    if (result === MARK_ADMIN_ALERT_READ_RESULTS.NOT_FOUND) {
      throw new ActionError("NOT_FOUND", "Alert not found");
    }

    revalidatePath(ADMIN_ALERTS_PATH);

    return { result };
  });

export const markAllAdminAlertsReadAction = actionClient
  .metadata({ actionName: "markAllAdminAlertsReadAction" })
  .inputSchema(markAllAdminAlertsReadSchema)
  .action(async ({ parsedInput: { severity, ...filter } }) => {
    const session = await requireAdmin();
    const count = await markAllAdminAlertsRead({ ...filter, target: severity, userId: session.userId });

    revalidatePath(ADMIN_ALERTS_PATH);

    return { count };
  });
