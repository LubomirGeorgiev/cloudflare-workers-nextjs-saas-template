"use client";

import { useState } from "react";
import { useAction } from "next-safe-action/hooks";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import {
  removePushDeviceAction,
  sendTestPushAction,
  updatePushDeviceSettingsAction,
} from "../../_actions/push-notification-actions";
import { ClientLocalTime } from "@/components/client-local-time";
import { ConfirmDestructiveDialog } from "@/components/confirm-destructive-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { UpdatePushDeviceSettingsSchema } from "@/schemas/admin-notifications.schema";
import {
  ADMIN_ALERT_SEVERITY_LABELS,
  ADMIN_ALERT_SOURCES,
  type AdminAlertKind,
  type AdminAlertSeverity,
  type AdminAlertSource,
} from "@/lib/admin-alerts/alert-kinds";
import { PUSH_DEVICE_NAME_MAX_LENGTH } from "@/constants";
import { DEFAULT_LOCALE } from "@/i18n/config";
import { PUSH_SEVERITY_LEVELS, shouldPushToDevice, type PushSeverityLevel } from "@/lib/push/push-rules";
import type { EditablePushSettings } from "@/lib/push/push-subscriptions";

import { unsubscribeThisBrowser } from "./browser-push";

/** One device of the admin: its name, its filters, "Send test", and "Remove device". */
export function DeviceCard({
  device,
  kinds,
  isCurrent,
  canSendTest,
  onCurrentDeviceRemoved,
}: {
  device: PushDeviceRow;
  kinds: PushAlertKindOption[];
  isCurrent: boolean;
  canSendTest: boolean;
  onCurrentDeviceRemoved: () => void;
}) {
  const [settings, setSettings] = useState<EditablePushSettings>(device);
  const { executeAsync: saveSettings } = useAction(updatePushDeviceSettingsAction);

  // Sends only the changed field, so a stale copy of the other fields never overwrites another tab.
  async function save(patch: DeviceSettingsPatch) {
    const previous = settings;
    setSettings((current) => applySettingsPatch({ settings: current, patch }));

    const result = await saveSettings({ subscriptionId: device.id, ...patch });

    if (result?.data) {
      setSettings(result.data);
      return;
    }

    // The write did not happen, so show the stored settings again.
    setSettings(previous);
    toast.error(result?.serverError?.message || "Could not save the device settings.");
  }

  return (
    <section className="flex flex-col gap-4 rounded-lg border p-4" aria-label={settings.deviceName}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        {/* The key resets the draft when the stored name changes, also when a save fails. */}
        <DeviceNameField
          key={settings.deviceName}
          deviceId={device.id}
          storedName={settings.deviceName}
          isCurrent={isCurrent}
          onSave={(deviceName) => void save({ deviceName })}
        />
        <SeverityLevelSelect
          value={settings.severityLevel}
          onChange={(severityLevel) => void save({ severityLevel })}
        />
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {SOURCE_GROUPS.map((group) => (
          <SourceGroup
            key={group.source}
            deviceId={device.id}
            title={group.title}
            description={group.description}
            isSourceOn={settings[group.settingKey]}
            onSourceChange={(isOn) => void save({ [group.settingKey]: isOn })}
            kinds={kinds.filter((kind) => kind.source === group.source)}
            settings={settings}
            onKindChange={(kind, enabled) => void save({ kindChange: { kind, enabled } })}
          />
        ))}
      </div>

      <CommentsSwitch
        deviceId={device.id}
        isOn={settings.commentsEnabled}
        onChange={(commentsEnabled) => void save({ commentsEnabled })}
      />

      <DeviceActions
        device={device}
        deviceName={settings.deviceName}
        isCurrent={isCurrent}
        canSendTest={canSendTest}
        onCurrentDeviceRemoved={onCurrentDeviceRemoved}
      />
    </section>
  );
}

function DeviceNameField({
  deviceId,
  storedName,
  isCurrent,
  onSave,
}: {
  deviceId: string;
  storedName: string;
  isCurrent: boolean;
  onSave: (deviceName: string) => void;
}) {
  const [draft, setDraft] = useState(storedName);
  const inputId = `push-device-name-${deviceId}`;

  function commit() {
    const trimmed = draft.trim();

    if (trimmed.length === 0) {
      setDraft(storedName);
      return;
    }

    if (trimmed !== storedName) {
      onSave(trimmed);
    }
  }

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2">
      <div className="flex items-center gap-2">
        <Label htmlFor={inputId}>Name</Label>
        {isCurrent ? <Badge variant="secondary">This device</Badge> : null}
      </div>
      <Input
        id={inputId}
        value={draft}
        maxLength={PUSH_DEVICE_NAME_MAX_LENGTH}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          }
        }}
        className="sm:max-w-sm"
      />
    </div>
  );
}

function SeverityLevelSelect({
  value,
  onChange,
}: {
  value: PushSeverityLevel;
  onChange: (level: PushSeverityLevel) => void;
}) {
  return (
    <div className="flex flex-col gap-2 sm:w-56">
      <Label>Alerts</Label>
      <Select
        value={value}
        onValueChange={(next) => {
          const level = SEVERITY_LEVEL_OPTIONS.find((option) => option === next);

          if (level) {
            onChange(level);
          }
        }}
      >
        <SelectTrigger aria-label="Alert level" className="w-full">
          <SelectValue>{() => SEVERITY_LEVEL_LABELS[value]}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {SEVERITY_LEVEL_OPTIONS.map((level) => (
            <SelectItem key={level} value={level}>
              {SEVERITY_LEVEL_LABELS[level]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

// Comment pushes skip the level, source, and kind filters above, so this switch is never disabled.
function CommentsSwitch({
  deviceId,
  isOn,
  onChange,
}: {
  deviceId: string;
  isOn: boolean;
  onChange: (isOn: boolean) => void;
}) {
  const switchId = `push-comments-${deviceId}`;

  return (
    <div className="flex items-start justify-between gap-4 rounded-md bg-muted/40 p-3">
      <div className="flex flex-col gap-0.5">
        <Label htmlFor={switchId} className="cursor-pointer">
          Comments and mentions
        </Label>
        <span className="text-xs text-muted-foreground">
          A push when an admin mentions you, or comments on an alert that you commented on. The
          alert level and the kind switches do not apply to these pushes.
        </span>
      </div>
      <Switch id={switchId} checked={isOn} onCheckedChange={onChange} />
    </div>
  );
}

function DeviceActions({
  device,
  deviceName,
  isCurrent,
  canSendTest,
  onCurrentDeviceRemoved,
}: {
  device: PushDeviceRow;
  deviceName: string;
  isCurrent: boolean;
  canSendTest: boolean;
  onCurrentDeviceRemoved: () => void;
}) {
  const router = useRouter();
  const { execute: sendTest, isExecuting: isSendingTest } = useAction(sendTestPushAction, {
    onSuccess: () => {
      toast.dismiss();
      toast.success("Test sent. It can take a few seconds to arrive.");
      router.refresh();
    },
    onError: ({ error }) => {
      toast.dismiss();
      toast.error(error.serverError?.message || "Could not send the test.");
      // A device that the push service no longer knows is gone from the list now.
      router.refresh();
    },
  });
  const { executeAsync: removeDevice } = useAction(removePushDeviceAction, {
    onSuccess: () => {
      toast.dismiss();
      toast.success("Device removed.");
      if (isCurrent) {
        void unsubscribeThisBrowser();
        onCurrentDeviceRemoved();
      }
      router.refresh();
    },
    onError: ({ error }) => {
      toast.dismiss();
      toast.error(error.serverError?.message || "Could not remove the device.");
    },
  });

  return (
    <div className="flex flex-col gap-3 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-xs text-muted-foreground">
        {device.lastSuccessAt
          ? <>Push service last accepted a push <ClientLocalTime value={device.lastSuccessAt} locale={DEFAULT_LOCALE} />.</>
          : "No push accepted yet."}
        {device.lastFailureAt
          ? <> Last failure <ClientLocalTime value={device.lastFailureAt} locale={DEFAULT_LOCALE} />.</>
          : null}
      </p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!canSendTest || isSendingTest}
          onClick={() => sendTest({ subscriptionId: device.id })}
        >
          {isSendingTest ? "Sending…" : "Send test"}
        </Button>
        <ConfirmDestructiveDialog
          trigger={
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="text-destructive hover:bg-destructive/10 hover:text-destructive"
            />
          }
          triggerLabel="Remove device"
          title={`Remove ${deviceName}?`}
          description="This device gets no more push notifications. To add it again, tap Enable on the device."
          confirmLabel="Remove device"
          pendingLabel="Removing…"
          onConfirm={() => removeDevice({ subscriptionId: device.id })}
        />
      </div>
    </div>
  );
}

function SourceGroup({
  deviceId,
  title,
  description,
  isSourceOn,
  onSourceChange,
  kinds,
  settings,
  onKindChange,
}: {
  deviceId: string;
  title: string;
  description: string;
  isSourceOn: boolean;
  onSourceChange: (isOn: boolean) => void;
  kinds: PushAlertKindOption[];
  settings: EditablePushSettings;
  onKindChange: (kind: AdminAlertKind, isOn: boolean) => void;
}) {
  const sourceSwitchId = `push-source-${deviceId}-${title}`;

  return (
    <div className="flex flex-col gap-3 rounded-md bg-muted/40 p-3">
      <div className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-0.5">
          <Label htmlFor={sourceSwitchId} className="cursor-pointer">
            {title}
          </Label>
          <span className="text-xs text-muted-foreground">{description}</span>
        </div>
        <Switch
          id={sourceSwitchId}
          checked={isSourceOn}
          disabled={settings.severityLevel === PUSH_SEVERITY_LEVELS.OFF}
          onCheckedChange={onSourceChange}
        />
      </div>
      <ul className="flex flex-col gap-2">
        {kinds.map((kind) => {
          const kindSwitchId = `push-kind-${deviceId}-${kind.kind}`;
          // The one rule decides it: a kind that its level or its source mutes cannot change here.
          const isKindReachable = shouldPushToDevice({
            alert: { kind: kind.kind, severity: kind.severity },
            device: { ...settings, disabledKinds: [] },
          });

          return (
            <li key={kind.kind} className="flex items-center justify-between gap-4">
              <Label
                htmlFor={kindSwitchId}
                className="flex min-w-0 flex-col gap-0.5 text-sm font-normal"
              >
                <span className="truncate">{kind.title}</span>
                <span className="text-xs text-muted-foreground">
                  {kind.isSenderSeverity ? "Error or warning, set by the sender" : ADMIN_ALERT_SEVERITY_LABELS[kind.severity]}
                </span>
              </Label>
              <Switch
                id={kindSwitchId}
                checked={!settings.disabledKinds.includes(kind.kind)}
                disabled={!isKindReachable}
                onCheckedChange={(isOn) => onKindChange(kind.kind, isOn)}
              />
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The settings that the page shows while a save is on its way. */
function applySettingsPatch({
  settings,
  patch: { kindChange, ...fields },
}: {
  settings: EditablePushSettings;
  patch: DeviceSettingsPatch;
}): EditablePushSettings {
  if (!kindChange) {
    return { ...settings, ...fields };
  }

  const otherKinds = settings.disabledKinds.filter((kind) => kind !== kindChange.kind);

  return { ...settings, ...fields, disabledKinds: kindChange.enabled ? otherKinds : [...otherKinds, kindChange.kind] };
}

const SEVERITY_LEVEL_OPTIONS = [
  PUSH_SEVERITY_LEVELS.OFF,
  PUSH_SEVERITY_LEVELS.ERRORS,
  PUSH_SEVERITY_LEVELS.ALL,
] as const;

const SEVERITY_LEVEL_LABELS = {
  off: "Off",
  errors: "Errors only",
  all: "Errors and warnings",
} as const satisfies Record<PushSeverityLevel, string>;

const SOURCE_GROUPS = [
  {
    source: ADMIN_ALERT_SOURCES.INTERNAL,
    settingKey: "internalEnabled",
    title: "Internal",
    description: "Alerts from this app: billing, jobs, email.",
  },
  {
    source: ADMIN_ALERT_SOURCES.EXTERNAL,
    settingKey: "externalEnabled",
    title: "External",
    description: "Alerts and heartbeats from your machines.",
  },
] as const satisfies readonly {
  source: AdminAlertSource;
  settingKey: "internalEnabled" | "externalEnabled";
  title: string;
  description: string;
}[];

type DeviceSettingsPatch = Omit<UpdatePushDeviceSettingsSchema, "subscriptionId">;

export interface PushDeviceRow extends EditablePushSettings {
  id: string;
  endpoint: string;
  /** ISO time. The card shows it in the zone of the browser. */
  lastSuccessAt: string | null;
  /** ISO time. The card shows it in the zone of the browser. */
  lastFailureAt: string | null;
}

export interface PushAlertKindOption {
  kind: AdminAlertKind;
  title: string;
  source: AdminAlertSource;
  /** The severity to test against the level. "error" for a kind whose sender picks it. */
  severity: AdminAlertSeverity;
  isSenderSeverity: boolean;
}
