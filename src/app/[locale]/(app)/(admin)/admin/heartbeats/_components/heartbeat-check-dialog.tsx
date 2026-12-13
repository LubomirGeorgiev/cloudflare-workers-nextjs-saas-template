"use client"

import { valibotResolver } from "@hookform/resolvers/valibot"
import { useAction } from "next-safe-action/hooks"
import { useRouter } from "next/navigation"
import { useState, type ReactElement, type ReactNode } from "react"
import { useForm, type UseFormReturn } from "react-hook-form"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  createHeartbeatCheckSchema,
  type CreateHeartbeatCheckSchema,
} from "@/schemas/admin-heartbeats.schema"

import { createHeartbeatCheckAction, updateHeartbeatCheckAction } from "../../_actions/heartbeat-actions"
import { formatDurationSeconds } from "./heartbeat-display"

// One dialog for create and edit. It validates with the schema that the server action parses, so
// the name and time rules are stated once (`admin-heartbeats.schema.ts`).
export function HeartbeatCheckDialog({
  trigger,
  triggerLabel,
  keyOptions,
  ingestScope,
  check,
}: {
  trigger: ReactElement
  /** A text label, or an icon plus its screen-reader text. */
  triggerLabel: ReactNode
  keyOptions: HeartbeatKeyOption[]
  /** As a prop: the scope catalog is `server-only`. */
  ingestScope: string
  /** Set to edit this check. Without it, the dialog creates a check. */
  check?: CreateHeartbeatCheckSchema & { checkId: string; keyLabel: string }
}) {
  const router = useRouter()
  const [isOpen, setIsOpen] = useState(false)
  const isEdit = check !== undefined
  // The key of a check can belong to another admin, so the picker keeps it as an option.
  const options = check && !keyOptions.some((option) => option.id === check.apiKeyId)
    ? [{ id: check.apiKeyId, label: check.keyLabel }, ...keyOptions]
    : keyOptions

  const form = useForm<CreateHeartbeatCheckSchema>({
    resolver: valibotResolver(createHeartbeatCheckSchema),
    defaultValues: check
      ? { name: check.name, intervalSeconds: check.intervalSeconds, graceSeconds: check.graceSeconds, apiKeyId: check.apiKeyId }
      : DEFAULT_VALUES,
  })

  function onSaved() {
    toast.success(isEdit ? "Check saved." : "Check created.")
    setIsOpen(false)
    if (!isEdit) {
      form.reset(DEFAULT_VALUES)
    }
    router.refresh()
  }

  const create = useAction(createHeartbeatCheckAction, {
    onError: ({ error }) => toast.error(error.serverError?.message || "Could not create the check."),
    onSuccess: onSaved,
  })
  const update = useAction(updateHeartbeatCheckAction, {
    onError: ({ error }) => toast.error(error.serverError?.message || "Could not save the check."),
    onSuccess: onSaved,
  })
  const isExecuting = create.isExecuting || update.isExecuting

  function submit(values: CreateHeartbeatCheckSchema) {
    if (check) {
      update.execute({ ...values, checkId: check.checkId })
    } else {
      create.execute(values)
    }
  }

  const selectedKeyId = form.watch("apiKeyId")
  const selectedKey = options.find((option) => option.id === selectedKeyId)

  return (
    <Dialog open={isOpen} onOpenChange={setIsOpen}>
      <DialogTrigger render={trigger}>{triggerLabel}</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{isEdit ? "Edit heartbeat check" : "New heartbeat check"}</DialogTitle>
          <DialogDescription>
            A job pings this check after each run. When no ping comes within the interval plus the
            grace time, staff get a &quot;Heartbeat missed&quot; alert.
          </DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form method="post" onSubmit={form.handleSubmit(submit)} className="space-y-5 pt-2">
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Name</FormLabel>
                  <FormControl>
                    <Input placeholder="nightly-backup" autoComplete="off" {...field} />
                  </FormControl>
                  <FormDescription>
                    The last part of the ping URL. Lowercase letters, digits, dots, dashes, and
                    underscores. A rename changes the URL.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <div className="grid gap-5 sm:grid-cols-2">
              <SecondsField form={form} name="intervalSeconds" label="Interval (seconds)" />
              <SecondsField form={form} name="graceSeconds" label="Grace time (seconds)" />
            </div>

            <FormField
              control={form.control}
              name="apiKeyId"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Key</FormLabel>
                  <Select value={field.value} onValueChange={(value) => field.onChange(value ?? "")}>
                    <FormControl>
                      <SelectTrigger className="w-full">
                        {/* Base UI reads the label off the mounted items, so a closed popup would show the raw id. */}
                        <SelectValue placeholder="Pick an ingest key">
                          {() => selectedKey?.label ?? "Pick an ingest key"}
                        </SelectValue>
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {options.map((option) => (
                        <SelectItem key={option.id} value={option.id}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormDescription>
                    {options.length === 0
                      ? `You have no ingest key. On the Internal API page, create a key whose only scope is ${ingestScope}.`
                      : `Only this key can ping the check. The list shows your keys whose only scope is ${ingestScope}.`}
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
              <Button type="submit" disabled={isExecuting}>
                {isExecuting ? "Saving..." : isEdit ? "Save" : "Create check"}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}

function SecondsField({
  form,
  name,
  label,
}: {
  form: UseFormReturn<CreateHeartbeatCheckSchema>
  name: "intervalSeconds" | "graceSeconds"
  label: string
}) {
  return (
    <FormField
      control={form.control}
      name={name}
      render={({ field }) => (
        <FormItem>
          <FormLabel>{label}</FormLabel>
          <FormControl>
            <Input
              type="number"
              inputMode="numeric"
              min={1}
              step={1}
              {...field}
              value={Number.isFinite(field.value) ? field.value : ""}
              onChange={(event) => field.onChange(event.target.valueAsNumber)}
            />
          </FormControl>
          <FormDescription>
            {Number.isFinite(field.value) ? formatDurationSeconds(field.value) : "A whole number of seconds."}
          </FormDescription>
          <FormMessage />
        </FormItem>
      )}
    />
  )
}

// One hour, with ten minutes of grace: a common schedule for an hourly job.
const DEFAULT_VALUES: CreateHeartbeatCheckSchema = {
  name: "",
  intervalSeconds: 3600,
  graceSeconds: 600,
  apiKeyId: "",
}

export interface HeartbeatKeyOption {
  id: string
  /** The key name and its masked hint. */
  label: string
}
