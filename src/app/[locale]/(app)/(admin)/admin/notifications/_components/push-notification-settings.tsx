"use client";

import { useEffect, useState } from "react";
import { useAction } from "next-safe-action/hooks";
import { useRouter } from "next/navigation";
import { BellRing, Info, Smartphone } from "lucide-react";
import { toast } from "sonner";

import { savePushSubscriptionAction } from "../../_actions/push-notification-actions";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { SavePushSubscriptionSchema } from "@/schemas/admin-notifications.schema";
import { cn } from "@/lib/utils";
import { PUSH_DEVICE_NAME_MAX_LENGTH } from "@/constants";

import {
  BROWSER_PUSH_SUPPORT,
  readBrowserPush,
  readPermission,
  readSubscriptionKeys,
  subscribeThisBrowser,
  type BrowserPushSnapshot,
  type BrowserPushSupport,
} from "./browser-push";
import { DeviceCard, type PushAlertKindOption, type PushDeviceRow } from "./device-card";

/**
 * The push part of the notifications page: this browser, and the list of the admin's devices.
 * The permission prompt opens only from a tap on "Enable", as Safari and Firefox require.
 */
export function PushNotificationSettings({
  vapidPublicKey,
  missingEnvVars,
  serviceWorkerScope,
  devices,
  kinds,
}: {
  /** Null when push is not set up on this deployment. */
  vapidPublicKey: string | null;
  missingEnvVars: string[];
  serviceWorkerScope: string;
  devices: PushDeviceRow[];
  kinds: PushAlertKindOption[];
}) {
  const browser = useBrowserPush({ vapidPublicKey });

  return (
    <div className="flex flex-col gap-6">
      {vapidPublicKey ? (
        <ThisDeviceCard
          vapidPublicKey={vapidPublicKey}
          serviceWorkerScope={serviceWorkerScope}
          browser={browser}
          isSaved={devices.some((device) => device.endpoint === browser.endpoint)}
        />
      ) : (
        <PushNotConfiguredAlert missingEnvVars={missingEnvVars} />
      )}
      <IosHelpCard isHighlighted={browser.support === BROWSER_PUSH_SUPPORT.IOS_INSTALL} />
      <DeviceList
        devices={devices}
        kinds={kinds}
        currentEndpoint={browser.endpoint}
        canSendTest={vapidPublicKey !== null}
        onCurrentDeviceRemoved={browser.forgetEndpoint}
      />
    </div>
  );
}

function PushNotConfiguredAlert({ missingEnvVars }: { missingEnvVars: string[] }) {
  return (
    <Alert variant="warning">
      <Info className="h-4 w-4" />
      <AlertTitle>Web Push is not set up</AlertTitle>
      <AlertDescription>
        <p>
          This deployment has no VAPID key pair, so no device gets push notifications. Error emails
          still work. Set these environment variables and deploy again:
        </p>
        <ul className="mt-2 flex flex-wrap gap-2">
          {missingEnvVars.map((name) => (
            <li key={name}>
              <code className="rounded bg-background/60 px-1.5 py-0.5 font-mono text-xs">{name}</code>
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

function ThisDeviceCard({
  vapidPublicKey,
  serviceWorkerScope,
  browser,
  isSaved,
}: {
  vapidPublicKey: string;
  serviceWorkerScope: string;
  browser: BrowserPushState;
  isSaved: boolean;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Smartphone className="h-5 w-5" />
          This device
        </CardTitle>
        <CardDescription>
          Get a push notification on this device when an alert opens, or when a read alert happens
          again.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {browser.support === BROWSER_PUSH_SUPPORT.READY ? (
          <ReadyDeviceState
            vapidPublicKey={vapidPublicKey}
            serviceWorkerScope={serviceWorkerScope}
            browser={browser}
            isSaved={isSaved}
          />
        ) : (
          <p className="text-sm text-muted-foreground">{BROWSER_PUSH_SUPPORT_MESSAGES[browser.support]}</p>
        )}
      </CardContent>
    </Card>
  );
}

function ReadyDeviceState({
  vapidPublicKey,
  serviceWorkerScope,
  browser,
  isSaved,
}: {
  vapidPublicKey: string;
  serviceWorkerScope: string;
  browser: BrowserPushState;
  isSaved: boolean;
}) {
  // A saved endpoint is not enough: after a key rotation or a revoked permission, no push arrives.
  const needsRepair = isSaved && (browser.hasStaleKey || browser.permission !== "granted");

  if (isSaved && !needsRepair) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge variant="success">Push is on</Badge>
        <span className="text-muted-foreground">Change the settings of this device in the list below.</span>
      </div>
    );
  }

  return (
    <>
      {browser.permission === "denied" ? (
        <Alert variant="destructive">
          <AlertDescription>{PERMISSION_DENIED_MESSAGE}</AlertDescription>
        </Alert>
      ) : null}
      {needsRepair && browser.permission !== "denied" ? (
        <Alert variant="warning">
          <AlertDescription>{REPAIR_MESSAGE}</AlertDescription>
        </Alert>
      ) : null}
      <EnableDeviceForm
        vapidPublicKey={vapidPublicKey}
        serviceWorkerScope={serviceWorkerScope}
        browser={browser}
        isRepair={needsRepair}
      />
    </>
  );
}

function EnableDeviceForm({
  vapidPublicKey,
  serviceWorkerScope,
  browser,
  isRepair,
}: {
  vapidPublicKey: string;
  serviceWorkerScope: string;
  browser: BrowserPushState;
  isRepair: boolean;
}) {
  const router = useRouter();
  const [deviceName, setDeviceName] = useState("");
  const [isEnabling, setIsEnabling] = useState(false);
  const { executeAsync: savePushSubscription } = useAction(savePushSubscriptionAction);
  // The user agent is known only in the browser. Until the admin types, the field follows it.
  const shownDeviceName = deviceName || browser.defaultDeviceName;

  async function enable() {
    setIsEnabling(true);

    const outcome = await enableThisDevice({
      vapidPublicKey,
      serviceWorkerScope,
      deviceName: shownDeviceName.trim(),
      save: savePushSubscription,
    });

    setIsEnabling(false);
    browser.setPermission(readPermission());

    if ("error" in outcome) {
      toast.error(outcome.error);
      return;
    }

    browser.setSubscribed(outcome.endpoint);
    toast.success("Push is on for this device.");
    router.refresh();
  }

  return (
    <>
      <div className="flex flex-col gap-2">
        <Label htmlFor="push-device-name">Device name</Label>
        <Input
          id="push-device-name"
          value={shownDeviceName}
          maxLength={PUSH_DEVICE_NAME_MAX_LENGTH}
          onChange={(event) => setDeviceName(event.target.value)}
          className="sm:max-w-sm"
        />
      </div>
      <div>
        <Button
          type="button"
          onClick={() => void enable()}
          disabled={isEnabling || shownDeviceName.trim().length === 0}
          className="w-full sm:w-auto"
        >
          <BellRing className="mr-2 h-4 w-4" />
          {isEnabling ? "Turning on…" : isRepair ? "Repair push on this device" : "Enable on this device"}
        </Button>
      </div>
    </>
  );
}

function IosHelpCard({ isHighlighted }: { isHighlighted: boolean }) {
  return (
    <section
      aria-labelledby="ios-push-help-title"
      className={cn(
        "flex gap-3 rounded-lg border p-4 text-sm",
        isHighlighted && "border-blue-200/80 bg-blue-50/80 text-blue-950 dark:border-blue-900/70 dark:bg-blue-950/30 dark:text-blue-100",
      )}
    >
      <Smartphone className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="flex flex-col gap-2">
        <h2 id="ios-push-help-title" className="font-medium leading-none">
          iPhone and iPad (iOS 16.4 or later)
        </h2>
        <ol className="list-decimal space-y-1 pl-5">
          <li>Open this page in Safari.</li>
          <li>Tap Share, then tap Add to Home Screen.</li>
          <li>Open the installed app from the Home Screen.</li>
          <li>Go to Notifications and tap Enable on this device.</li>
        </ol>
      </div>
    </section>
  );
}

function DeviceList({
  devices,
  kinds,
  currentEndpoint,
  canSendTest,
  onCurrentDeviceRemoved,
}: {
  devices: PushDeviceRow[];
  kinds: PushAlertKindOption[];
  currentEndpoint: string | null;
  canSendTest: boolean;
  onCurrentDeviceRemoved: () => void;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Your devices</CardTitle>
        <CardDescription>
          Each device has its own filters. A device gets an alert only when its level, its source,
          and its kind are all on. Comments and mentions have their own switch, which these filters
          do not change.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {devices.length === 0 ? (
          <p className="text-sm text-muted-foreground">No devices yet.</p>
        ) : (
          devices.map((device) => (
            <DeviceCard
              key={device.id}
              device={device}
              kinds={kinds}
              isCurrent={device.endpoint === currentEndpoint}
              canSendTest={canSendTest}
              onCurrentDeviceRemoved={onCurrentDeviceRemoved}
            />
          ))
        )}
      </CardContent>
    </Card>
  );
}

/** The browser state, read once after the first render, and the setters that the actions use. */
function useBrowserPush({ vapidPublicKey }: { vapidPublicKey: string | null }): BrowserPushState {
  const [snapshot, setSnapshot] = useState<BrowserPushSnapshot>(INITIAL_BROWSER_PUSH);

  // Browser APIs only: none of them exist during the server render.
  useEffect(() => {
    let isCancelled = false;

    void readBrowserPush({ vapidPublicKey }).then((state) => {
      if (!isCancelled) {
        setSnapshot(state);
      }
    });

    return () => {
      isCancelled = true;
    };
  }, [vapidPublicKey]);

  return {
    ...snapshot,
    setPermission: (permission) => setSnapshot((current) => ({ ...current, permission })),
    // A new subscription always uses the current key of the server.
    setSubscribed: (endpoint) => setSnapshot((current) => ({ ...current, endpoint, hasStaleKey: false })),
    forgetEndpoint: () => setSnapshot((current) => ({ ...current, endpoint: null, hasStaleKey: false })),
  };
}

/** Asks for permission, subscribes, and saves the device. Never throws: it returns the error text. */
async function enableThisDevice({
  vapidPublicKey,
  serviceWorkerScope,
  deviceName,
  save,
}: {
  vapidPublicKey: string;
  serviceWorkerScope: string;
  deviceName: string;
  save: (input: SavePushSubscriptionSchema) => Promise<{ data?: unknown; serverError?: { message: string } } | undefined>;
}): Promise<{ endpoint: string } | { error: string }> {
  try {
    const subscription = await subscribeThisBrowser({ vapidPublicKey, serviceWorkerScope });

    if (!subscription) {
      return { error: PERMISSION_DENIED_MESSAGE };
    }

    const result = await save({ endpoint: subscription.endpoint, keys: readSubscriptionKeys(subscription), deviceName });

    if (result?.data) {
      return { endpoint: subscription.endpoint };
    }

    // `actionClient` turns a validation failure into a `serverError` too.
    return { error: result?.serverError?.message || "Could not save this device." };
  } catch (error) {
    // Chromium throws AbortError when it cannot reach its push service (FCM), e.g. in Brave or Helium.
    if (error instanceof DOMException && error.name === "AbortError") {
      return { error: PUSH_SERVICE_UNAVAILABLE_MESSAGE };
    }

    return { error: error instanceof Error ? error.message : "Could not turn on push for this device." };
  }
}

const INITIAL_BROWSER_PUSH: BrowserPushSnapshot = {
  support: BROWSER_PUSH_SUPPORT.CHECKING,
  permission: "default",
  endpoint: null,
  hasStaleKey: false,
  defaultDeviceName: "",
};

const BROWSER_PUSH_SUPPORT_MESSAGES = {
  checking: "Checking this browser…",
  unsupported: "This browser does not support Web Push. Use a current Chrome, Edge, Firefox, or Safari.",
  ios_install:
    "On iPhone and iPad, push works only in the app on the Home Screen. Follow the steps below, then open this page in the app.",
} as const satisfies Record<Exclude<BrowserPushSupport, "ready">, string>;

const PERMISSION_DENIED_MESSAGE =
  "Notifications are blocked for this site. Allow them in the browser settings, then try again.";

const PUSH_SERVICE_UNAVAILABLE_MESSAGE =
  "This browser could not reach its push service. Some privacy browsers, for example Brave and Helium, turn it off. Use Chrome, Edge, Firefox, or Safari, or turn on Google push services in the browser settings.";

const REPAIR_MESSAGE =
  "This device gets no push notifications now. The push key of this site changed, or the browser lost the permission. Tap Repair to turn push on again.";

interface BrowserPushState extends BrowserPushSnapshot {
  setPermission: (permission: NotificationPermission) => void;
  setSubscribed: (endpoint: string) => void;
  forgetEndpoint: () => void;
}
