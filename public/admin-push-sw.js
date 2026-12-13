// Web Push for the admin panel (src/app/[locale]/(app)/(admin)/admin/notifications/).
// No fetch handler on purpose: this worker never sees a page request or a response.

const FALLBACK_TITLE = "Admin alert";
const NOTIFICATION_ICON = "/logo.png";

self.addEventListener("install", () => {
  void self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  const payload = readPayload(event);

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      // The alert id: a second send of the same alert replaces the first on the device.
      tag: payload.tag,
      data: { url: payload.url },
      icon: NOTIFICATION_ICON,
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(openTarget(sameOriginUrl(event.notification.data?.url)));
});

function readPayload(event) {
  const data = parseJson(event.data);

  return {
    title: stringOr({ value: data.title, fallback: FALLBACK_TITLE }),
    body: stringOr({ value: data.body, fallback: "" }),
    tag: stringOr({ value: data.tag, fallback: undefined }),
    url: stringOr({ value: data.url, fallback: self.registration.scope }),
  };
}

function parseJson(messageData) {
  try {
    return messageData?.json() ?? {};
  } catch {
    return {};
  }
}

function stringOr({ value, fallback }) {
  return typeof value === "string" ? value : fallback;
}

// A payload must not send the admin to another site.
function sameOriginUrl(value) {
  const url = new URL(typeof value === "string" ? value : self.registration.scope, self.location.origin);

  return url.origin === self.location.origin ? url.href : self.registration.scope;
}

async function openTarget(url) {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const adminWindow = windows.find((client) => client.url.startsWith(self.registration.scope));

  if (adminWindow && (await showInWindow({ client: adminWindow, url }))) {
    return;
  }

  await self.clients.openWindow(url);
}

// Safari can reject focus() and navigate(), and only a window that this worker controls can navigate.
// Any failure returns false, so the caller opens a new window and the click always shows the alert.
async function showInWindow({ client, url }) {
  try {
    const focused = await client.focus();

    if (focused.url !== url) {
      await focused.navigate(url);
    }

    return true;
  } catch {
    return false;
  }
}
