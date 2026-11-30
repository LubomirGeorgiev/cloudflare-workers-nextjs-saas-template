"use client";

import { Cloud, Database, FileCode, Globe, Loader2, RefreshCw, Search, Trash2, Zap } from "lucide-react";
import { useAction } from "next-safe-action/hooks";
import { useState } from "react";
import { toast } from "sonner";

import { runSystemAction } from "@/app/[locale]/(app)/(admin)/admin/_actions/system-actions";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EDGE_HTML_CACHE_TTL_MINUTES } from "@/constants/cache-control";
import { MARKDOWN_PAGE_CACHE_PREFIX, VINEXT_CACHE_PREFIX } from "@/constants/kv-prefixes";
import type { AdminSystemActionAvailability } from "@/lib/admin/system-actions";
import { cn } from "@/lib/utils";

type ActionKey =
  | "rebuild-all"
  | "clear-search-cache-all"
  | "clear-cms-cache"
  | "purge-vinext-kv-cache"
  | "purge-workers-cdn-cache"
  | "purge-edge-html-cache"
  | "purge-cloudflare-cdn-cache";

type SystemActionInput = NonNullable<Parameters<typeof runSystemAction>[0]>;

interface PendingConfirm {
  key: ActionKey;
  input: SystemActionInput;
  title: string;
  description: string;
  destructive?: boolean;
}

const GLOBAL_ACTIONS = [
  {
    key: "rebuild-all" as ActionKey,
    icon: Search,
    title: "Rebuild all search indexes",
    description:
      "Rebuilds the search index of every searchable collection. Use it after a bulk content change.",
    variant: "outline" as const,
    confirm: {
      input: { type: "rebuild-search-index" } satisfies SystemActionInput,
      title: "Rebuild all search indexes?",
      description: "This can take a while when there is a lot of content.",
    },
  },
  {
    key: "clear-search-cache-all" as ActionKey,
    icon: RefreshCw,
    title: "Clear search cache",
    description:
      "Clears cached search results. Use it when search shows old results but the index is current.",
    variant: "outline" as const,
    confirm: {
      input: { type: "clear-search-cache" } satisfies SystemActionInput,
      title: "Clear the search cache?",
      description: "The next searches read from the indexes again.",
    },
  },
  {
    key: "clear-cms-cache" as ActionKey,
    icon: Database,
    title: "Clear CMS cache",
    description:
      "Clears cached CMS content and the pages built from it. Use it when a published change doesn't show.",
    variant: "outline" as const,
    confirm: {
      input: { type: "clear-cms-cache" } satisfies SystemActionInput,
      title: "Clear the CMS cache?",
      description:
        "Pages load CMS content from the database again. Database load goes up until the cache fills.",
    },
  },
  {
    key: "purge-vinext-kv-cache" as ActionKey,
    icon: Trash2,
    title: "Purge Vinext KV cache",
    description:
      "Deletes the cached page data and Markdown pages in KV. Use it when old data stays after a deploy.",
    variant: "destructive" as const,
    confirm: {
      input: { type: "purge-vinext-kv-cache" } satisfies SystemActionInput,
      title: "Purge the Vinext and Markdown KV caches?",
      description: `This deletes every KV key that starts with ${VINEXT_CACHE_PREFIX} or ${MARKDOWN_PAGE_CACHE_PREFIX}. Pages rebuild them on the next request.`,
      destructive: true,
    },
  },
  {
    key: "purge-workers-cdn-cache" as ActionKey,
    icon: Globe,
    title: "Purge Workers CDN cache",
    description:
      "Clears the cached sitemap, robots.txt, llms.txt, OpenGraph images, Markdown pages, docs search, and OpenAPI document. Use it when one of them is out of date.",
    variant: "destructive" as const,
    confirm: {
      input: { type: "purge-workers-cdn-cache" } satisfies SystemActionInput,
      title: "Purge the Workers CDN cache?",
      description:
        "These responses load from the Worker again until the cache refills. Stored HTML pages and KV don't change.",
      destructive: true,
    },
  },
  {
    key: "purge-edge-html-cache" as ActionKey,
    icon: FileCode,
    title: "Purge edge HTML cache",
    description:
      "Deletes the stored HTML pages that signed-out visitors get. Use it after you change a var or a secret.",
    variant: "destructive" as const,
    confirm: {
      input: { type: "purge-edge-html-cache" } satisfies SystemActionInput,
      title: "Purge the stored edge HTML pages?",
      description:
        `This deletes the stored pages in this data center. If the zone purge is set up, it also clears every other data center. If not, copies elsewhere expire within ${EDGE_HTML_CACHE_TTL_MINUTES} minutes.`,
      destructive: true,
    },
  },
  {
    key: "purge-cloudflare-cdn-cache" as ActionKey,
    icon: Cloud,
    // Hidden when the zone purge isn't configured. `ZonePurgeMissingAlert` shows the setup.
    availabilityKey: "purgeCloudflareCdnCache" as const,
    title: "Purge Cloudflare CDN cache",
    description:
      "Purges the whole Cloudflare zone cache, like the deploy step does. Use it when the other purges aren't enough.",
    variant: "destructive" as const,
    confirm: {
      input: { type: "purge-cloudflare-cdn-cache" } satisfies SystemActionInput,
      title: "Purge the whole Cloudflare zone cache?",
      description:
        "This purges the zone cache for every URL the Worker serves, in every data center. Files under /_next/static/* and responses in Workers Caching keep their cache; use the Purge Workers CDN cache action for those. Expect a traffic spike and slower first responses.",
      destructive: true,
    },
  },
] as const;

type GlobalAction = (typeof GLOBAL_ACTIONS)[number];

const DEFAULT_SYSTEM_ACTION_RESULT: SystemActionToast = {
  message: "Task finished.",
  partial: false,
};

interface SystemActionToast {
  message: string;
  partial: boolean;
}

// A partial result ran but left part of the work undone, so it must not read as success.
function showSystemActionToast({ message, partial }: SystemActionToast): void {
  if (partial) {
    toast.warning(message);
    return;
  }

  toast.success(message);
}

/** An action the Worker cannot perform is not offered; the rest are always available. */
function isActionAvailable({
  action,
  availability,
}: {
  action: GlobalAction;
  availability: AdminSystemActionAvailability;
}): boolean {
  return "availabilityKey" in action ? availability[action.availabilityKey] : true;
}

export function SystemActions({ availability }: { availability: AdminSystemActionAvailability }) {
  const [activeAction, setActiveAction] = useState<ActionKey | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);

  const { execute } = useAction(runSystemAction, {
    onSuccess: ({ data }) => {
      showSystemActionToast(data ?? DEFAULT_SYSTEM_ACTION_RESULT);
      setActiveAction(null);
    },
    onError: ({ error }) => {
      toast.error(error.serverError?.message || "Task failed.");
      setActiveAction(null);
    },
  });

  function handleAction(key: ActionKey, params: Parameters<typeof execute>[0]) {
    setActiveAction(key);
    void execute(params);
  }

  function confirmPending() {
    if (!pendingConfirm) {
      return;
    }
    const { key, input } = pendingConfirm;
    setPendingConfirm(null);
    handleAction(key, input);
  }

  const isAnyExecuting = activeAction !== null;

  return (
    <>
      <Card>
        <CardHeader>
          <div className="flex items-center gap-3">
            <div className="p-1.5 bg-primary/10 rounded-md shrink-0">
              <Zap className="h-4 w-4 text-primary" />
            </div>
            <div>
              <CardTitle>System actions</CardTitle>
              <CardDescription>
                Rebuild search indexes and clear caches.
              </CardDescription>
            </div>
          </div>
        </CardHeader>

        <CardContent>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {GLOBAL_ACTIONS.filter((action) => isActionAvailable({ action, availability })).map((
              { key, icon: Icon, title, description, variant, confirm },
            ) => (
              <div key={key} className="rounded-lg border p-4 flex flex-col gap-3">
                <div className="flex items-start gap-3">
                  <div className="p-1.5 bg-muted rounded-md mt-0.5 shrink-0">
                    <Icon className="h-4 w-4 text-muted-foreground" />
                  </div>
                  <div>
                    <p className="text-sm font-medium leading-tight">{title}</p>
                    <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                      {description}
                    </p>
                  </div>
                </div>
                <Button
                  size="sm"
                  variant={variant}
                  disabled={isAnyExecuting}
                  className="w-full mt-auto"
                  onClick={() =>
                    setPendingConfirm({
                      key,
                      input: confirm.input,
                      title: confirm.title,
                      description: confirm.description,
                      destructive: "destructive" in confirm && confirm.destructive,
                    })
                  }
                >
                  {activeAction === key ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Icon className="h-3.5 w-3.5" />
                  )}
                  {activeAction === key ? "Running…" : "Run"}
                </Button>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <AlertDialog
        open={pendingConfirm !== null}
        onOpenChange={(open) => !open && setPendingConfirm(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{pendingConfirm?.title}</AlertDialogTitle>
            <AlertDialogDescription>{pendingConfirm?.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isAnyExecuting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmPending}
              disabled={isAnyExecuting}
              className={cn(
                pendingConfirm?.destructive && buttonVariants({ variant: "destructive" }),
              )}
            >
              {isAnyExecuting ? "Running…" : "Confirm"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
