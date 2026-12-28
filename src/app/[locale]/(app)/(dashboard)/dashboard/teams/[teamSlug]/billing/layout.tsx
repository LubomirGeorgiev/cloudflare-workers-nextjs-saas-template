import { ClientMessagesProvider } from "@/components/client-messages-provider";
import { CLIENT_MESSAGE_SCOPES } from "@/i18n/client-namespaces";
import type { Locale } from "@/i18n/config";

// The billing copy is large and only this page reads it, so the other dashboard pages do not ship it.
export default function TeamBillingMessagesLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: Locale }>;
}) {
  return (
    <ClientMessagesProvider params={params} namespaces={CLIENT_MESSAGE_SCOPES.teamBilling.namespaces}>
      {children}
    </ClientMessagesProvider>
  );
}
