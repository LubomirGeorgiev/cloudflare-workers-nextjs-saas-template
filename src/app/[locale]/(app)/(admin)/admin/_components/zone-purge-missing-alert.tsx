import { AlertTriangle } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { EDGE_HTML_CACHE_TTL_MINUTES } from "@/constants/cache-control";

export function ZonePurgeMissingAlert() {
  return (
    <Alert variant="warning">
      <AlertTriangle className="size-4" />
      <AlertTitle>{ZONE_PURGE_MISSING_TITLE}</AlertTitle>
      <AlertDescription className="space-y-2">
        <p>
          Set <code className="font-mono text-xs">CLOUDFLARE_API_TOKEN</code> with the Zone Cache
          Purge permission. Then set{" "}
          <code className="font-mono text-xs">CLOUDFLARE_ZONE_ID</code>, or set{" "}
          <code className="font-mono text-xs">CLOUDFLARE_ACCOUNT_ID</code> and give the token the
          Workers Scripts Read permission.
        </p>
        <p>{ZONE_PURGE_MISSING_EFFECT}</p>
      </AlertDescription>
    </Alert>
  );
}

export const ZONE_PURGE_MISSING_TITLE =
  "The Cloudflare zone purge is not configured";

const ZONE_PURGE_MISSING_EFFECT =
  "Until then, CMS edits and the Purge edge HTML cache action clear stored pages in one data " +
  `center only. Other data centers serve old pages for up to ${EDGE_HTML_CACHE_TTL_MINUTES} ` +
  "minutes. The other purges still work.";
