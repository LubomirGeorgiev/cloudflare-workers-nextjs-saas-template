"use client";

import { Check, Copy } from "lucide-react";

import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// Copy affordance for snippets, endpoint URLs, and other one-value blocks. The label is the
// accessible name, and also visible text with `showLabel`, so callers pass copy already translated.
export function CopyToClipboardButton({
  value,
  label,
  showLabel = false,
  className,
}: {
  value: string;
  label: string;
  showLabel?: boolean;
  className?: string;
}) {
  const { copy, hasCopied } = useCopyToClipboard();
  const Icon = hasCopied ? Check : Copy;

  return (
    <Button
      type="button"
      size="sm"
      variant={showLabel ? "outline" : "ghost"}
      onClick={() => copy(value)}
      aria-label={label}
      title={label}
      className={cn("shrink-0", !showLabel && "text-muted-foreground hover:text-foreground", className)}
    >
      <Icon aria-hidden className="h-3.5 w-3.5" />
      {showLabel ? label : null}
    </Button>
  );
}
