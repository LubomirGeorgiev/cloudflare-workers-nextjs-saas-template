import { notFound } from "next/navigation";

import { ClientMessagesProvider } from "@/components/client-messages-provider";
import NavFooterLayout from "@/layouts/NavFooterLayout";
import { CLIENT_MESSAGE_SCOPES } from "@/i18n/client-namespaces";
import { isEnabledLocale, type Locale } from "@/i18n/config";

// Vinext renders this layout even when the root layout refuses the locale. An unmatched path that
// the proxy skips, such as `/api/nope`, then arrives with "api" as its locale.
export default async function MarketingLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: Locale }>;
}) {
  const { locale } = await params;
  if (!isEnabledLocale(locale)) {
    notFound();
  }

  return (
    <ClientMessagesProvider params={params} namespaces={CLIENT_MESSAGE_SCOPES.marketing.namespaces}>
      <NavFooterLayout params={params}>{children}</NavFooterLayout>
    </ClientMessagesProvider>
  );
}
