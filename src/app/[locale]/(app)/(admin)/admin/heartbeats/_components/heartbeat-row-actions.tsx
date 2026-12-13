"use client"

import { Pause, Pencil, Play, Trash2 } from "lucide-react"
import { useAction } from "next-safe-action/hooks"
import { useRouter } from "next/navigation"
import type { ReactNode } from "react"
import { toast } from "sonner"

import { ConfirmDestructiveDialog } from "@/components/confirm-destructive-dialog"
import { Button } from "@/components/ui/button"

import { deleteHeartbeatCheckAction, setHeartbeatCheckPausedAction } from "../../_actions/heartbeat-actions"
import { HeartbeatCheckDialog, type HeartbeatKeyOption } from "./heartbeat-check-dialog"

export function HeartbeatRowActions({
  check,
  keyOptions,
  ingestScope,
}: {
  check: {
    checkId: string
    name: string
    intervalSeconds: number
    graceSeconds: number
    apiKeyId: string
    keyLabel: string
    isPaused: boolean
  }
  keyOptions: HeartbeatKeyOption[]
  ingestScope: string
}) {
  const router = useRouter()

  const pause = useAction(setHeartbeatCheckPausedAction, {
    onError: ({ error }) => {
      toast.error(error.serverError?.message || "Could not change the check.")
    },
    onSuccess: ({ input }) => {
      toast.success(input.paused ? "Check paused." : "Check resumed. Its clock starts now.")
      router.refresh()
    },
  })

  const remove = useAction(deleteHeartbeatCheckAction, {
    onError: ({ error }) => {
      toast.error(error.serverError?.message || "Could not delete the check.")
    },
    onSuccess: () => {
      toast.success("Check deleted.")
      router.refresh()
    },
  })

  return (
    <div className="flex items-center justify-end gap-1">
      <HeartbeatCheckDialog
        trigger={<Button size="icon" variant="ghost" title="Edit" />}
        triggerLabel={<IconLabel icon={<Pencil aria-hidden />} label={`Edit ${check.name}`} />}
        keyOptions={keyOptions}
        ingestScope={ingestScope}
        check={check}
      />
      <Button
        size="icon"
        variant="ghost"
        title={check.isPaused ? "Resume" : "Pause"}
        disabled={pause.isExecuting}
        onClick={() => pause.execute({ checkId: check.checkId, paused: !check.isPaused })}
      >
        <IconLabel
          icon={check.isPaused ? <Play aria-hidden /> : <Pause aria-hidden />}
          label={`${check.isPaused ? "Resume" : "Pause"} ${check.name}`}
        />
      </Button>
      <ConfirmDestructiveDialog
        trigger={
          <Button
            size="icon"
            variant="ghost"
            title="Delete"
            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
          />
        }
        triggerLabel={<IconLabel icon={<Trash2 aria-hidden />} label={`Delete ${check.name}`} />}
        pendingLabel="Deleting…"
        title={`Delete the check "${check.name}"?`}
        description="Pings to this name then get 404, and no missed alert comes. Its alerts stay. You can't undo this."
        confirmLabel="Delete"
        onConfirm={() => remove.executeAsync({ checkId: check.checkId })}
      />
    </div>
  )
}

function IconLabel({ icon, label }: { icon: ReactNode; label: string }) {
  return (
    <>
      {icon}
      <span className="sr-only">{label}</span>
    </>
  )
}
