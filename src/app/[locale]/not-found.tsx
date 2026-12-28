import { NotFoundContent } from "@/components/not-found-content";

// Vinext renders this boundary into the payload of every page below `[locale]`, so keep it small.
// A route group that wants its own chrome around a 404 adds a `not-found.tsx` beside its layout.
export default function NotFound() {
  return (
    <main>
      <NotFoundContent />
    </main>
  );
}
