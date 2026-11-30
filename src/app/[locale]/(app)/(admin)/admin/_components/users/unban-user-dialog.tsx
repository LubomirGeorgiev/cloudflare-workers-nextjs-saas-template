"use client"

import { valibotResolver } from "@hookform/resolvers/valibot"
import { useState } from "react"
import { useForm } from "react-hook-form"
import { useAction } from "next-safe-action/hooks"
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
import { Form } from "@/components/ui/form"
import {
  unbanUserSchema,
  type UnbanUserInput,
  type UnbanUserSchema,
} from "@/schemas/admin-users.schema"
import { unbanUserAction } from "../../_actions/user-ban-actions"
import { BanDecisionFields } from "./ban-decision-fields"

// An unban needs an internal reason too, like the ban.

/** What lifting the ban doesn't restore, shown before staff confirm. */
function NotRestoredList({ cancelledSubscriptionCount }: { cancelledSubscriptionCount: number }) {
  return (
    <div className="rounded-md border bg-muted/40 p-4 text-sm">
      <p className="font-medium">Lifting the ban restores sign-in only. It doesn&apos;t restore:</p>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
        <li>API keys. The user has to create new ones.</li>
        <li>Connected apps. Each app has to be authorized again.</li>
        <li>Sent invitations. They have to be sent again.</li>
        {cancelledSubscriptionCount > 0 ? (
          <li>
            {cancelledSubscriptionCount === 1
              ? "The cancelled subscription"
              : `The ${cancelledSubscriptionCount} cancelled subscriptions`}
            . The owner has to subscribe again. Unused paid time isn&apos;t refunded. If a refund
            is owed, issue it in Stripe.
          </li>
        ) : null}
        <li>A free trial they already used.</li>
      </ul>
      <p className="mt-2 text-muted-foreground">Team memberships didn&apos;t change during the ban.</p>
    </div>
  )
}

export function UnbanUserDialog({
  userId,
  email,
  cancelledSubscriptionCount,
}: {
  userId: string
  email: string | null
  /** From the latest ban event, so the dialog and the notice tell the same billing story. */
  cancelledSubscriptionCount: number
}) {
  const [isOpen, setIsOpen] = useState(false)

  const form = useForm<UnbanUserInput, unknown, UnbanUserSchema>({
    resolver: valibotResolver(unbanUserSchema),
    defaultValues: {
      userId,
      internalReason: "",
      externalReason: undefined,
      sendEmail: true,
    },
  })

  const { execute, isExecuting } = useAction(unbanUserAction, {
    onError: ({ error }) => {
      toast.error(error.serverError?.message || "Could not lift the ban.")
    },
    onSuccess: ({ data }) => {
      if (data?.noticeOutcome === "queue-failed") {
        toast.warning("Ban lifted, but the notice wasn't queued. Send it by hand.")
      } else {
        toast.success(
          data?.noticeOutcome === "queued"
            ? "Ban lifted. A notice was queued."
            : "Ban lifted. No notice was sent.",
        )
      }
      setIsOpen(false)
      form.reset()
    },
  })

  // The form holds the schema INPUT, where `sendEmail` is optional; its default is `true`.
  const sendEmail = form.watch("sendEmail") ?? true
  const hasEmail = Boolean(email)

  return (
    <Dialog open={isOpen} onOpenChange={setIsOpen}>
      <DialogTrigger render={<Button />}>Lift this ban</DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Lift this ban</DialogTitle>
          <DialogDescription>
            The account can sign in again right away.
          </DialogDescription>
        </DialogHeader>

        <NotRestoredList cancelledSubscriptionCount={cancelledSubscriptionCount} />

        <Form {...form}>
          <form method="post" onSubmit={form.handleSubmit((values) => execute(values))} className="space-y-5 pt-2">
            <BanDecisionFields
              control={form.control}
              sendEmail={sendEmail}
              hasEmail={hasEmail}
              internalReasonPlaceholder="Appeal upheld; the chargebacks were fraud on their card"
              externalReasonPlaceholder="Thanks for your patience while we reviewed this."
              sendEmailLabel="Email the user that their account is restored"
              sendEmailDescription="The email also lists what wasn't restored."
            />

            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
              <Button type="submit" disabled={isExecuting}>
                {isExecuting ? "Lifting..." : "Lift this ban"}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
