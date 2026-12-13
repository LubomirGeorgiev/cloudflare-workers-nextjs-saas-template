import { ADMIN_PUSH_SERVICE_WORKER_PATH } from "@/lib/push/admin-web-app";
import { defaultPushDeviceName } from "@/lib/push/device-name";
import type { SavePushSubscriptionSchema } from "@/schemas/admin-notifications.schema";

// The browser push layer of the notifications page, with no React. Call these only in the
// browser: none of the APIs exist during the server render.

/** What the browser can do, and the push subscription it already has, if any. */
export async function readBrowserPush({ vapidPublicKey }: { vapidPublicKey: string | null }): Promise<BrowserPushSnapshot> {
  const defaultDeviceName = defaultPushDeviceName({
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints,
  });
  const isSupported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

  if (!isSupported) {
    // iOS exposes Web Push only to a Home Screen app, so Safari in a tab has no PushManager.
    const support = isIosDevice() && !isStandaloneDisplay()
      ? BROWSER_PUSH_SUPPORT.IOS_INSTALL
      : BROWSER_PUSH_SUPPORT.UNSUPPORTED;

    return { support, permission: "default", endpoint: null, hasStaleKey: false, defaultDeviceName };
  }

  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();

  return {
    support: BROWSER_PUSH_SUPPORT.READY,
    permission: Notification.permission,
    endpoint: subscription?.endpoint ?? null,
    hasStaleKey: subscription && vapidPublicKey
      ? hasStaleServerKey({ subscriptionKey: subscription.options.applicationServerKey, vapidPublicKey })
      : false,
    defaultDeviceName,
  };
}

/** Null when the admin did not allow notifications. Reuses a subscription made with this key. */
export async function subscribeThisBrowser({
  vapidPublicKey,
  serviceWorkerScope,
}: {
  vapidPublicKey: string;
  serviceWorkerScope: string;
}): Promise<PushSubscription | null> {
  // First, before any other await: Safari shows the prompt only inside the tap.
  const permission = await Notification.requestPermission();

  if (permission !== "granted") {
    return null;
  }

  await navigator.serviceWorker.register(ADMIN_PUSH_SERVICE_WORKER_PATH, { scope: serviceWorkerScope });
  const registration = await navigator.serviceWorker.ready;
  const applicationServerKey = base64UrlToBytes(vapidPublicKey);
  const existing = await registration.pushManager.getSubscription();
  const existingKey = existing?.options.applicationServerKey;

  if (existing && existingKey && isSameKey({ left: new Uint8Array(existingKey), right: applicationServerKey })) {
    return existing;
  }

  // A subscription made with an old VAPID key cannot receive pushes signed with the new one.
  await existing?.unsubscribe();

  return registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
}

export async function unsubscribeThisBrowser(): Promise<void> {
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();

  await subscription?.unsubscribe();
}

/** Empty keys fail the save schema, which then names the missing key. */
export function readSubscriptionKeys(subscription: PushSubscription): SavePushSubscriptionSchema["keys"] {
  const keys = subscription.toJSON().keys ?? {};

  return { p256dh: keys.p256dh ?? "", auth: keys.auth ?? "" };
}

export function readPermission(): NotificationPermission {
  return "Notification" in window ? Notification.permission : "default";
}

/**
 * True when the subscription uses another VAPID key than the server, after a key rotation. A
 * browser that does not report the key gets the benefit of the doubt, or the repair never ends.
 */
export function hasStaleServerKey({
  subscriptionKey,
  vapidPublicKey,
}: {
  subscriptionKey: ArrayBuffer | null;
  vapidPublicKey: string;
}): boolean {
  if (!subscriptionKey) {
    return false;
  }

  return !isSameKey({ left: new Uint8Array(subscriptionKey), right: base64UrlToBytes(vapidPublicKey) });
}

export function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes;
}

function isSameKey({ left, right }: { left: Uint8Array; right: Uint8Array }): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

// iPadOS 13+ sends a Mac user agent. Only a touch screen tells it apart from a Mac.
function isIosDevice(): boolean {
  return /\b(?:iPhone|iPad|iPod)\b/u.test(navigator.userAgent)
    || (/\bMacintosh\b/u.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
}

function isStandaloneDisplay(): boolean {
  const iosStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;

  return iosStandalone || window.matchMedia("(display-mode: standalone)").matches;
}

export const BROWSER_PUSH_SUPPORT = {
  CHECKING: "checking",
  UNSUPPORTED: "unsupported",
  IOS_INSTALL: "ios_install",
  READY: "ready",
} as const;

export type BrowserPushSupport = typeof BROWSER_PUSH_SUPPORT[keyof typeof BROWSER_PUSH_SUPPORT];

export interface BrowserPushSnapshot {
  support: BrowserPushSupport;
  permission: NotificationPermission;
  endpoint: string | null;
  /** The subscription of this browser uses an old VAPID key, so it gets no more pushes. */
  hasStaleKey: boolean;
  defaultDeviceName: string;
}
