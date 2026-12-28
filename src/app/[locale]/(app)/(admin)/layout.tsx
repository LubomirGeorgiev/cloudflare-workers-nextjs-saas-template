import { ClientMessagesProvider } from "@/components/client-messages-provider";
import { CLIENT_MESSAGE_SCOPES } from "@/i18n/client-namespaces";
import type { Locale } from "@/i18n/config";

// Exists only to scope the client messages; `admin/layout.tsx` below owns the chrome.
export default function AdminMessagesLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: Locale }>;
}) {
  return (
    <ClientMessagesProvider params={params} namespaces={CLIENT_MESSAGE_SCOPES.admin.namespaces}>
      {children}
    </ClientMessagesProvider>
  );
}
