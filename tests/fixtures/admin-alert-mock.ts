import { vi } from "vitest";

import type { RecordAdminAlertParams } from "@/lib/admin-alerts/record-admin-alert";

/**
 * A mock of `record-admin-alert.ts` around one `recordAdminAlert` mock. A module mock replaces the
 * module whole, so the two record modes call the mock here, as the real ones call `recordAdminAlert`.
 */
export function mockRecordAdminAlertModule(recordAdminAlert: (params: RecordAdminAlertParams) => Promise<boolean>) {
  return {
    STORE_FAILED_MESSAGE: "Admin alert store failed",
    RECORD_ADMIN_ALERT_RESULTS: { STORED: "stored", REFUSED: "refused" },
    recordAdminAlert,
    recordAdminAlertOrThrow: vi.fn(async (params: RecordAdminAlertParams) => {
      if (!(await recordAdminAlert(params))) {
        throw new Error("Admin alert store failed");
      }

      return "stored";
    }),
    recordAdminAlertInBackground: vi.fn((params: RecordAdminAlertParams) => {
      void recordAdminAlert(params);
    }),
  };
}
