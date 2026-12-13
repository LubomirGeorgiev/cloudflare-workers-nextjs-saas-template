"use client";

import { valibotResolver } from "@hookform/resolvers/valibot";
import { useForm } from "react-hook-form";
import { useAction } from "next-safe-action/hooks";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { createAdminApiKeyAction } from "../../_actions/admin-api-key-actions";
import { ApiKeyCreationDialog } from "@/components/api-keys/api-key-creation-dialog";
import { ApiKeyExpirySelect } from "@/components/api-keys/api-key-expiry-select";
import { ApiKeySecretPanel } from "@/components/api-keys/api-key-secret-panel";
import { ScopePicker, type ScopeOption } from "@/components/api-keys/scope-picker";
import { Button } from "@/components/ui/button";
import {
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import {
  createAdminApiKeySchema,
  type CreateAdminApiKeySchema,
} from "@/schemas/admin-api-key.schema";

// Scope options and endpoint URLs come in as props. Importing them here would put the internal
// scope catalog and paths in a public JavaScript chunk.

export interface AdminApiEndpoints {
  rest: string;
  mcp: string;
}

export function CreateAdminApiKeyDialog({
  scopeOptions,
  ingestScope,
  endpoints,
}: {
  scopeOptions: ScopeOption[];
  ingestScope: string;
  endpoints: AdminApiEndpoints;
}) {
  return (
    <ApiKeyCreationDialog
      triggerLabel="Create internal key"
      renderForm={(onCreated) => (
        <CreateAdminApiKeyForm scopeOptions={scopeOptions} ingestScope={ingestScope} onCreated={onCreated} />
      )}
      renderSecret={({ secret, onDone }) => (
        <AdminApiKeySecretReveal secret={secret} endpoints={endpoints} onDone={onDone} />
      )}
    />
  );
}

function CreateAdminApiKeyForm({
  scopeOptions,
  ingestScope,
  onCreated,
}: {
  scopeOptions: ScopeOption[];
  ingestScope: string;
  onCreated: (secret: string | null) => void;
}) {
  const router = useRouter();

  const form = useForm<CreateAdminApiKeySchema>({
    resolver: valibotResolver(createAdminApiKeySchema),
    defaultValues: { name: "", scopes: [], expiresInDays: undefined },
  });

  const { execute, isExecuting } = useAction(createAdminApiKeyAction, {
    onError: ({ error }) => {
      toast.dismiss();
      toast.error(error.serverError?.message || "Could not create the key.");
    },
    onSuccess: ({ data }) => {
      toast.dismiss();
      toast.success("Internal key created.");
      onCreated(data?.secret ?? null);
      form.reset({ name: "", scopes: [], expiresInDays: undefined });
      router.refresh();
    },
  });

  const selectedScopes = form.watch("scopes") ?? [];
  // Mirrors the never-expires rule in `createAdminApiKey` (src/lib/admin/admin-api-keys.ts).
  const isIngestKey = selectedScopes.includes(ingestScope);

  return (
    <>
      <DialogHeader>
        <DialogTitle>Create an internal key</DialogTitle>
        <DialogDescription>
          An API key with <code>admin:*</code> scopes. It doesn&apos;t appear in your account
          settings. Each request checks that you still have the admin role.
        </DialogDescription>
      </DialogHeader>

      <Form {...form}>
        <form
          method="post"
          onSubmit={form.handleSubmit((values) => execute(values))}
          className="space-y-5 pt-2"
        >
          <FormField
            control={form.control}
            name="name"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Name</FormLabel>
                <FormControl>
                  <Input placeholder="Ops runbook agent" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="scopes"
            render={() => (
              <div className="space-y-2">
                <ScopePicker
                  label="Internal scopes"
                  options={scopeOptions}
                  selectedScopes={selectedScopes}
                  exclusiveScope={ingestScope}
                  onChange={(scopes) => {
                    form.setValue("scopes", scopes, { shouldValidate: true, shouldDirty: true });
                    if (scopes.includes(ingestScope)) {
                      form.setValue("expiresInDays", undefined, { shouldValidate: true });
                    }
                  }}
                />
                {isIngestKey ? (
                  <p className="text-xs text-muted-foreground">
                    An ingest key holds only <code className="font-mono">{ingestScope}</code>, so a leaked
                    key can send alerts but read nothing.
                  </p>
                ) : null}
              </div>
            )}
          />

          <FormField
            control={form.control}
            name="expiresInDays"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Expiry</FormLabel>
                <ApiKeyExpirySelect
                  value={field.value}
                  onChange={field.onChange}
                  label="Expiry"
                  neverLabel="Never expires"
                  formatDays={(days) => `${days} days`}
                  disabled={isIngestKey}
                />
                {isIngestKey ? (
                  <p className="text-xs text-muted-foreground">
                    An ingest key never expires. An expired key would make every check of its machine
                    miss at the same time. Rotate it by hand.
                  </p>
                ) : null}
                <FormMessage />
              </FormItem>
            )}
          />

          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
            <Button type="submit" disabled={isExecuting}>
              Create key
            </Button>
          </DialogFooter>
        </form>
      </Form>
    </>
  );
}

function AdminApiKeySecretReveal({
  secret,
  endpoints,
  onDone,
}: {
  secret: string;
  endpoints: AdminApiEndpoints;
  onDone: () => void;
}) {
  return (
    <ApiKeySecretPanel
      secret={secret}
      title="Copy this key now"
      description="You'll only see it once. It works only with the internal endpoints below."
      onDone={onDone}
    >
      <div className="space-y-3 text-sm">
        <EndpointRow label="REST" url={endpoints.rest} />
        <EndpointRow label="MCP" url={endpoints.mcp} />
        <p className="text-xs text-muted-foreground">
          Send it as <code>Authorization: Bearer &lt;key&gt;</code>.
        </p>
      </div>
    </ApiKeySecretPanel>
  );
}

function EndpointRow({ label, url }: { label: string; url: string }) {
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <div className="rounded-md border bg-muted/40 p-2">
        <code className="break-all font-mono text-xs">{url}</code>
      </div>
    </div>
  );
}
