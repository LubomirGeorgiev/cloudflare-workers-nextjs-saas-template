"use client";

import { useState } from "react";
import { startRegistration } from "@simplewebauthn/browser";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import {
  generateRegistrationOptionsAction,
  verifyRegistrationAction,
  deletePasskeyAction,
} from "./passkey-settings.actions";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ClientRelativeTime } from "@/components/client-relative-time";
import { formatDeviceDescription } from "@/utils/format-device-description";
import { ConfirmDestructiveDialog } from "@/components/confirm-destructive-dialog";
import { useRouter } from "next/navigation";
import { useAction } from "next-safe-action/hooks";
import { PASSKEY_AUTHENTICATOR_IDS } from "@/utils/passkey-authenticator-ids";
import { cn } from "@/lib/utils";
import { useLocale, useTranslations } from "@/i18n/client";
import type { ParsedUserAgent } from "@/types";

interface PasskeyRegistrationButtonProps {
  email: string;
  className?: string;
  onSuccess?: () => void;
}

function PasskeyRegistrationButton({ email, className, onSuccess }: PasskeyRegistrationButtonProps) {
  const router = useRouter();
  const t = useTranslations("Client.Settings.Security");

  const { executeAsync: generateOptions } = useAction(generateRegistrationOptionsAction);
  const { executeAsync: verifyRegistration } = useAction(verifyRegistrationAction);

  // One local busy flag spanning the whole flow (both server actions plus the WebAuthn browser
  // ceremony between them). Set at handler entry and cleared in finally, so there's no not-busy
  // frame between steps for a double-click to slip through.
  const [isRegistering, setIsRegistering] = useState(false);

  const handleRegister = async () => {
    setIsRegistering(true);
    try {
      const optionsResult = await generateOptions({ email });

      if (optionsResult?.serverError || !optionsResult?.data) {
        toast.error(optionsResult?.serverError?.message ?? t("toastOptionsError"));
        return;
      }

      // Start the registration process in the browser
      const registrationResponse = await startRegistration({
        optionsJSON: optionsResult.data,
      });

      // Send the response back to the server for verification
      const verificationResult = await verifyRegistration({
        email,
        response: registrationResponse,
      });

      if (verificationResult?.serverError) {
        toast.error(verificationResult.serverError.message);
        return;
      }

      toast.success(t("toastRegisterSuccess"));
      onSuccess?.();
      router.refresh();
    } catch (error) {
      console.error("Passkey registration error:", error);
      // The browser writes its error text for developers, in English.
      toast.error(t("toastRegisterError"));
    } finally {
      setIsRegistering(false);
    }
  };

  return (
    <Button
      onClick={handleRegister}
      disabled={isRegistering}
      className={className}
    >
      {isRegistering ? t("registering") : t("registerButton")}
    </Button>
  );
}

interface Passkey {
  id: string;
  credentialId: string;
  userId: string;
  createdAt: Date;
  aaguid: string | null;
  userAgent: string | null;
  parsedUserAgent?: ParsedUserAgent;
}

interface PasskeysListProps {
  passkeys: Passkey[];
  currentPasskeyId: string | null;
  email: string | null;
}

export function PasskeysList({ passkeys, currentPasskeyId, email }: PasskeysListProps) {
  const router = useRouter();
  const locale = useLocale();
  const t = useTranslations("Client.Settings.Security");
  const tDevice = useTranslations("Client.Settings.Device");
  const { executeAsync: deletePasskey } = useAction(deletePasskeyAction, {
    onError: ({ error }) => {
      toast.error(error.serverError?.message || t("toastDeleteError"));
    },
    onSuccess: () => {
      toast.success(t("toastDeleteSuccess"));
      router.refresh();
    }
  });

  const isCurrentPasskey = (passkey: Passkey) =>
    passkey.credentialId === currentPasskeyId;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold">{t("passkeysHeading")}</h2>
          <p className="text-sm text-muted-foreground">
            {t("passkeysSubheading")}
          </p>
        </div>
        {email && (
          <PasskeyRegistrationButton
            email={email}
            className="w-full sm:w-auto"
          />
        )}
      </div>

      <div className="space-y-4">
        {passkeys.map((passkey) => (
          <Card key={passkey.id} className={cn(!isCurrentPasskey(passkey) ? "bg-card/40" : "border-3 border-primary/20 shadow-lg bg-secondary/30")}>
            <CardHeader>
              <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="space-y-2">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:gap-2">
                    <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                      {passkey.aaguid && (PASSKEY_AUTHENTICATOR_IDS as Record<string, string>)[passkey.aaguid] || t("unknownAuthenticator")}
                      {isCurrentPasskey(passkey) && <Badge>{t("currentPasskeyBadge")}</Badge>}
                    </CardTitle>
                    <div className="text-sm text-muted-foreground whitespace-nowrap">
                      · <ClientRelativeTime value={passkey.createdAt} locale={locale} />
                    </div>
                  </div>
                  {passkey.parsedUserAgent && (
                    <CardDescription className="text-sm">
                      {formatDeviceDescription({ t: tDevice, parsedUserAgent: passkey.parsedUserAgent })}
                    </CardDescription>
                  )}
                </div>
                <div>
                  {!isCurrentPasskey(passkey) && (
                    <ConfirmDestructiveDialog
                      trigger={
                        <Button size="sm" variant="destructive" className="w-full sm:w-auto" />
                      }
                      triggerLabel={t("deletePasskey")}
                      title={t("deletePasskeyConfirmTitle")}
                      description={t("deletePasskeyConfirmDescription")}
                      confirmLabel={t("deletePasskey")}
                      pendingLabel={t("deletingPasskey")}
                      onConfirm={() => deletePasskey({ credentialId: passkey.credentialId })}
                    />
                  )}
                </div>
              </div>
            </CardHeader>
          </Card>
        ))}

        {passkeys.length === 0 && (
          <div className="text-center text-muted-foreground mt-10">
            {t("emptyState")}
          </div>
        )}
      </div>
    </div>
  );
}
