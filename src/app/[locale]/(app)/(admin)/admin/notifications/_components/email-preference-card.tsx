"use client";

import { useState } from "react";
import { useAction } from "next-safe-action/hooks";
import { toast } from "sonner";

import { updateAdminEmailPreferenceAction } from "../../_actions/push-notification-actions";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

export function EmailPreferenceCard({ initialPreference }: { initialPreference: EmailPreference }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Email</CardTitle>
        <CardDescription>
          Emails do not need a device with push. Each switch is off until you turn it on.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {EMAIL_SWITCHES.map((item) => (
          <EmailSwitch key={item.field} item={item} initialEnabled={initialPreference[item.field]} />
        ))}
      </CardContent>
    </Card>
  );
}

// Each switch saves only its own field, so the two switches cannot overwrite each other.
function EmailSwitch({ item, initialEnabled }: { item: EmailSwitchItem; initialEnabled: boolean }) {
  const [isEnabled, setIsEnabled] = useState(initialEnabled);
  const switchId = `admin-email-switch-${item.field}`;

  const { execute, isExecuting } = useAction(updateAdminEmailPreferenceAction, {
    onSuccess: ({ data }) => {
      toast.dismiss();
      toast.success(data?.[item.field] ? item.onMessage : item.offMessage);
    },
    onError: ({ error }) => {
      // Show the stored value again: the write did not happen.
      setIsEnabled((value) => !value);
      toast.dismiss();
      toast.error(error.serverError?.message || "Could not save the email setting.");
    },
  });

  return (
    <div className="flex items-center justify-between gap-4 rounded-md border p-3">
      <div className="flex flex-col gap-0.5">
        <Label htmlFor={switchId} className="cursor-pointer">
          {item.label}
        </Label>
        <span className="text-xs text-muted-foreground">{item.description}</span>
      </div>
      <Switch
        id={switchId}
        checked={isEnabled}
        disabled={isExecuting}
        onCheckedChange={(checked) => {
          setIsEnabled(checked);
          execute({ [item.field]: checked });
        }}
      />
    </div>
  );
}

const EMAIL_SWITCHES = [
  {
    field: "emailErrorsEnabled",
    label: "Email me about error alerts",
    description: "One email for each error alert, internal or external.",
    onMessage: "Error emails are on.",
    offMessage: "Error emails are off.",
  },
  {
    field: "emailCommentsEnabled",
    label: "Email me about comments and mentions",
    description:
      "An email when an admin mentions you, or comments on an alert that you commented on. It holds no comment text.",
    onMessage: "Comment emails are on.",
    offMessage: "Comment emails are off.",
  },
] as const satisfies readonly EmailSwitchItem[];

interface EmailPreference {
  emailErrorsEnabled: boolean;
  emailCommentsEnabled: boolean;
}

interface EmailSwitchItem {
  field: keyof EmailPreference;
  label: string;
  description: string;
  onMessage: string;
  offMessage: string;
}
