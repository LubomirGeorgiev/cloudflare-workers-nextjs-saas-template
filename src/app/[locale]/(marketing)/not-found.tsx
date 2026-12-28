import { NotFoundContent } from "@/components/not-found-content";

// Renders inside the marketing layout, so the menu and the footer stay and are not rendered twice.
export default function MarketingNotFound() {
  return <NotFoundContent />;
}
