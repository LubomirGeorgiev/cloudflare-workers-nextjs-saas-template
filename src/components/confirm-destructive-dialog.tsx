"use client";

import { useState, type ReactElement, type ReactNode } from "react";
import { useTranslations } from "@/i18n/client";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

// The canonical "are you sure?" for an irreversible action. Hand-rolling this block is how the
// codebase ended up with five near-identical copies; add a prop here rather than a sixth.
export function ConfirmDestructiveDialog(props: ConfirmDestructiveDialogProps) {
  const { title, description, confirmLabel, pendingLabel, onConfirm } = props;
  const tCommon = useTranslations("Client.Common");
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const [isPending, setIsPending] = useState(false);
  const isOpen = props.open ?? uncontrolledOpen;

  function setOpen(next: boolean) {
    if (props.open === undefined) {
      setUncontrolledOpen(next);
    } else {
      props.onOpenChange?.(next);
    }
  }

  function handleOpenChange(next: boolean) {
    // A running action keeps the dialog open, so Escape or an outside click cannot hide it.
    if (isPending && !next) {
      return;
    }
    setOpen(next);
  }

  async function confirm() {
    setIsPending(true);

    try {
      await onConfirm();
    } catch {
      // The action's own onError toast reports the failure; this only stops an unhandled rejection.
    } finally {
      setIsPending(false);
      setOpen(false);
    }
  }

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      {props.trigger ? (
        <DialogTrigger render={props.trigger}>{props.triggerLabel}</DialogTrigger>
      ) : null}
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="mt-4 flex-col gap-4 sm:mt-0 sm:flex-row sm:gap-0">
          <DialogClose
            render={<Button variant="outline" className="w-full sm:w-auto" />}
            disabled={isPending}
          >
            {tCommon("cancel")}
          </DialogClose>
          <Button
            variant="destructive"
            onClick={confirm}
            disabled={isPending}
            className="w-full sm:w-auto"
          >
            {isPending ? pendingLabel : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface ConfirmDestructiveDialogBaseProps {
  title: string;
  description: ReactNode;
  confirmLabel: string;
  /** Replaces `confirmLabel` while the action runs. */
  pendingLabel: string;
  /**
   * Return the action's promise (`executeAsync`, not `execute`) so the dialog can show progress.
   * It closes once the action settles either way, and the action's toast reports the result.
   */
  onConfirm: () => void | Promise<unknown>;
}

/** The dialog opens from its own trigger button. */
interface TriggerModeProps extends ConfirmDestructiveDialogBaseProps {
  /** The button shell that opens the dialog: callers own its variant, size, and classes. */
  trigger: ReactElement;
  /** What renders inside the trigger — a label, or an icon plus its screen-reader text. */
  triggerLabel: ReactNode;
  open?: never;
  onOpenChange?: never;
}

/** The caller owns the open state, for example a dialog opened from a menu item. */
interface ControlledModeProps extends ConfirmDestructiveDialogBaseProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger?: never;
  triggerLabel?: never;
}

type ConfirmDestructiveDialogProps = TriggerModeProps | ControlledModeProps;
