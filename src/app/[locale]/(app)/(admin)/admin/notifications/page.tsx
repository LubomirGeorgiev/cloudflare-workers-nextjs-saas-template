import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";
import { ADMIN_NOTIFICATIONS_PATH } from "@/constants";
import { getLocale } from "@/i18n/server";
import {
  ADMIN_ALERT_KINDS,
  ADMIN_ALERT_SEVERITIES,
  type AdminAlertKind,
} from "@/lib/admin-alerts/alert-kinds";
import { selectAdminAppScope } from "@/lib/push/admin-web-app";
import {
  getOwnEmailPreference,
  listOwnPushDevices,
  toEditablePushSettings,
  type PushDevice,
} from "@/lib/push/push-subscriptions";
import { getVapidPublicKey, listMissingWebPushEnvVars } from "@/lib/push/web-push";
import { requireAdminOrRedirectHome } from "@/utils/auth-redirect";

import { EmailPreferenceCard } from "./_components/email-preference-card";
import { type PushAlertKindOption, type PushDeviceRow } from "./_components/device-card";
import { PushNotificationSettings } from "./_components/push-notification-settings";

export const metadata: Metadata = {
  title: "Notifications | Admin",
  description: "Web Push and email notifications for admin alerts",
};

export default async function AdminNotificationsPage() {
  await requireAdminOrRedirectHome();

  const [devices, emailPreference, locale] = await Promise.all([
    listOwnPushDevices(),
    getOwnEmailPreference(),
    getLocale(),
  ]);
  const vapidPublicKey = getVapidPublicKey();

  return (
    <>
      <PageHeader
        items={[
          { href: "/admin", label: "Admin" },
          { href: ADMIN_NOTIFICATIONS_PATH, label: "Notifications" },
        ]}
      />
      <main className="flex w-full min-w-0 max-w-4xl flex-col gap-6 p-4 sm:p-6">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-bold sm:text-3xl">Notifications</h1>
          <p className="text-sm text-muted-foreground">
            Get admin alerts on your devices. Each device has its own settings. Only you see and
            change your devices.
          </p>
        </div>
        <EmailPreferenceCard initialPreference={emailPreference} />
        <PushNotificationSettings
          vapidPublicKey={vapidPublicKey}
          missingEnvVars={vapidPublicKey ? [] : listMissingWebPushEnvVars()}
          serviceWorkerScope={selectAdminAppScope(locale)}
          devices={devices.map(toDeviceRow)}
          kinds={toKindOptions()}
        />
      </main>
    </>
  );
}

function toDeviceRow(device: PushDevice): PushDeviceRow {
  return {
    id: device.id,
    endpoint: device.endpoint,
    ...toEditablePushSettings(device),
    lastSuccessAt: device.lastSuccessAt?.toISOString() ?? null,
    lastFailureAt: device.lastFailureAt?.toISOString() ?? null,
  };
}

function toKindOptions(): PushAlertKindOption[] {
  return (Object.keys(ADMIN_ALERT_KINDS) as AdminAlertKind[]).map((kind) => {
    const definition: (typeof ADMIN_ALERT_KINDS)[AdminAlertKind] = ADMIN_ALERT_KINDS[kind];
    const isSenderSeverity = "severityFromSender" in definition && definition.severityFromSender;

    return {
      kind,
      title: definition.title,
      source: definition.source,
      // The sender of an external alert can pick "error", so only the "off" level mutes it.
      severity: isSenderSeverity ? ADMIN_ALERT_SEVERITIES.ERROR : definition.severity,
      isSenderSeverity,
    };
  });
}
