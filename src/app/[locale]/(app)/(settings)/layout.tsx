import { ClientMessagesProvider } from "@/components/client-messages-provider";
import { CLIENT_MESSAGE_SCOPES } from "@/i18n/client-namespaces";
import type { Locale } from "@/i18n/config";

// Exists only to scope the client messages; `settings/layout.tsx` below owns the chrome.
export default function SettingsMessagesLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: Locale }>;
}) {
  return (
    <ClientMessagesProvider params={params} namespaces={CLIENT_MESSAGE_SCOPES.settings.namespaces}>
      {children}
    </ClientMessagesProvider>
  );
}
