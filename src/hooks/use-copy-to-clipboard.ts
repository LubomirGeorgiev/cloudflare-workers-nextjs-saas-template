"use client";

import { useTranslations } from "@/i18n/client";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

// How long a copy button shows its "copied" state before it goes back to "copy".
const COPIED_RESET_MS = 2000;

/**
 * One clipboard write with its toast pair and a short "copied" flag, so no caller has to re-roll
 * `navigator.clipboard.writeText` and silently drop the confirmation.
 *
 * `successMessage` names what was copied when the generic "Copied" is not enough; pass it already
 * translated, because the caller owns the namespace the noun lives in. `showSuccessToast: false` is
 * for a caller that shows its own confirmation; a failure still toasts. Resolves to the outcome.
 */
export function useCopyToClipboard() {
  const tCommon = useTranslations("Client.Common");
  const [hasCopied, setHasCopied] = useState(false);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(resetTimer.current), []);

  async function copy(
    value: string,
    options?: { successMessage?: string; showSuccessToast?: boolean }
  ): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(value);
      setHasCopied(true);
      // A second copy inside the window restarts it.
      clearTimeout(resetTimer.current);
      resetTimer.current = setTimeout(() => setHasCopied(false), COPIED_RESET_MS);
      if (options?.showSuccessToast !== false) {
        toast.success(options?.successMessage ?? tCommon("copied"));
      }
      return true;
    } catch {
      toast.error(tCommon("copyFailed"));
      return false;
    }
  }

  return { copy, hasCopied };
}
