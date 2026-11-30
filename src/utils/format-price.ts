import type { Locale } from "@/i18n/config";

// Formats a Stripe amount in the smallest unit (for example, cents) in the app locale. Whole amounts
// drop the fraction. Pass the locale: `undefined` uses the Worker's locale on the server.
export function formatPrice({ amount, currency, locale }: { amount: number; currency: string; locale: Locale }): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: currency.toUpperCase(),
    minimumFractionDigits: amount % 100 === 0 ? 0 : 2,
  }).format(amount / 100);
}
