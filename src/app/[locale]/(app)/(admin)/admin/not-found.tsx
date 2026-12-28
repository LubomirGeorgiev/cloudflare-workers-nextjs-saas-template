import { buttonVariants } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";

// Renders inside the admin layout, so a missing user, team, or media file keeps the sidebar.
export default function AdminNotFound() {
  return (
    <div className="container mx-auto flex flex-1 flex-col items-center justify-center px-4 py-24 text-center">
      <h1 className="text-3xl font-semibold tracking-tight text-foreground">Page not found</h1>
      <p className="mt-4 max-w-xl text-muted-foreground">
        The page does not exist, or the record was deleted.
      </p>
      <Link href="/admin" className={cn(buttonVariants(), "mt-8")}>
        Go to the admin panel
      </Link>
    </div>
  );
}
