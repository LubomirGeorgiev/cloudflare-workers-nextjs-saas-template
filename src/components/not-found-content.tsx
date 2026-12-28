import { buttonVariants } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import { getTranslations } from "@/i18n/server";
import { cn } from "@/lib/utils";

// A not-found boundary gets no `params`, so the locale comes from the request: the URL locale that
// `src/proxy.ts` forwards.
export async function NotFoundContent() {
  const t = await getTranslations("NotFound");

  return (
    <div className="container mx-auto flex flex-col items-center px-4 py-24 text-center sm:py-32">
      <h1 className="font-display text-4xl font-semibold tracking-tight text-foreground sm:text-5xl">
        {t("title")}
      </h1>
      <p className="mt-4 max-w-xl text-lg text-muted-foreground">{t("description")}</p>
      <Link href="/" className={cn(buttonVariants(), "mt-8")}>
        {t("goHome")}
      </Link>
    </div>
  );
}
