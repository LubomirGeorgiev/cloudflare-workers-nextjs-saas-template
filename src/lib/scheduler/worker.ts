import { EU_WITHDRAWAL_ENABLED } from "@/constants";
import { OAUTH_MAINTENANCE_INTERVAL_MINUTES } from "@/constants/oauth";
import {
  R2_ORPHAN_SWEEP_ENABLED,
  RETENTION_SWEEP_INTERVAL_MINUTES,
} from "@/constants/retention";
import { ADMIN_ALERT_DEDUPE_WINDOWS } from "@/lib/admin-alerts/alert-rules";
import { recordAdminAlert, type RecordAdminAlertParams } from "@/lib/admin-alerts/record-admin-alert";
import { runAdminAlertPushSweep } from "@/lib/push/alert-push-job";
import { claimPacedRun } from "@/lib/scheduler/paced-run";
import { dispatchScheduledJobsToQueue, getSchedulerQueueDelayLimitSeconds } from "@/lib/scheduler/scheduler";
import { runScheduledJob } from "@/lib/scheduler/job-handlers";
import {
  EMAIL_TEMPLATE_TYPES,
  SCHEDULED_JOB_TYPES,
  type ScheduledQueueMessage,
} from "@/lib/scheduler/jobs";
import { recordSpanException, withSpan } from "@/utils/trace";

// KV keys that pace the sweeps. Renaming one restarts that cadence once.
const OAUTH_MAINTENANCE_TASK = "oauth";
const RETENTION_TASK = "retention";
const EU_WITHDRAWAL_RECOVERY_TASK = "eu_withdrawal_recovery";
// A dropped resume chain waits at most one day plus its stall time, far inside the art. 13 deadline.
const EU_WITHDRAWAL_RECOVERY_INTERVAL_MINUTES = 24 * 60;

// Keep equal to `max_retries` of the queue consumer in wrangler.jsonc (a test checks this). The
// runtime cannot read it. The queue drops a message after attempt `max_retries + 1`.
// oxlint-disable-next-line project/no-unused-module-exports -- exported for the wrangler.jsonc check.
export const SCHEDULER_QUEUE_MAX_RETRIES = 5;

const JOB_SPAN_NAME = "app.scheduler.job";
const MAINTENANCE_SPAN_NAME = "app.scheduler.maintenance";
const JOB_TYPE_ATTRIBUTE = "app.scheduler.job_type";
const ATTEMPTS_ATTRIBUTE = "app.scheduler.attempts";
const EMAIL_TEMPLATE_ATTRIBUTE = "app.scheduler.email_template";
const TASK_ATTRIBUTE = "app.scheduler.task";
const OUTCOME_ATTRIBUTE = "app.scheduler.outcome";
// The queue body is not validated before the span, so an unknown value collapses to this.
const UNKNOWN_ATTRIBUTE_VALUE = "unknown";

const JOB_OUTCOME = {
  ACKED: "acked",
  DEFERRED: "deferred",
  RETRIED: "retried",
} as const;

// A task span is `ok` or `failed`. A paced claim span is `skipped_not_claimed` or `dispatched`, and
// each task it dispatched reports its own result, so a child failure never shows on the claim span.
const MAINTENANCE_OUTCOME = {
  DISPATCHED: "dispatched",
  FAILED: "failed",
  OK: "ok",
  SKIPPED_NOT_CLAIMED: "skipped_not_claimed",
} as const;

// Span values for `app.scheduler.task`, each with the label the failure log has always used.
const MAINTENANCE_TASK_LABELS = {
  admin_alert_push_sweep: "admin alert push sweep",
  excess_cms_version_purge: "excess CMS version history purge",
  expired_admin_alert_purge: "expired admin alert purge",
  expired_api_key_purge: "expired API key purge",
  expired_team_invitation_purge: "expired team invitation purge",
  heartbeat_sweep: "heartbeat sweep",
  oauth_expired_cimd_prune: "OAuth expired CIMD mirror pruning",
  oauth_expired_data_purge: "OAuth expired data purge",
  oauth_maintenance: "OAuth maintenance",
  oauth_verified_client_renewal: "OAuth verified client renewal",
  eu_withdrawal_maintenance: "EU withdrawal maintenance",
  eu_withdrawal_resume_recovery: "EU withdrawal resume recovery",
  orphaned_r2_object_purge: "orphaned R2 object purge",
  retention_maintenance: "retention maintenance",
  trial_reservation_recovery: "trial reservation recovery sweep",
} as const;

const KNOWN_JOB_TYPES: ReadonlySet<string> = new Set(Object.values(SCHEDULED_JOB_TYPES));
const KNOWN_EMAIL_TEMPLATES: ReadonlySet<string> = new Set(Object.values(EMAIL_TEMPLATE_TYPES));

// Mirrors isBillingEnabled() from @/flags, inlined to keep this cron entrypoint free of the
// server-only trial-recovery graph at module load; the Stripe-dependent sweep is imported
// lazily only when billing is actually configured.
function isBillingConfigured(): boolean {
  return Boolean(
    process.env.STRIPE_SECRET_KEY &&
    process.env.STRIPE_WEBHOOK_SECRET &&
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY,
  );
}

function getRetryDelaySeconds(attempts: number): number {
  const baseDelaySeconds = 30;
  const delaySeconds = baseDelaySeconds * Math.max(1, attempts);
  return Math.min(delaySeconds, getSchedulerQueueDelayLimitSeconds());
}

function isLastQueueAttempt(attempts: number): boolean {
  return attempts > SCHEDULER_QUEUE_MAX_RETRIES;
}

function getSecondsUntilRunAt(runAt: string): number {
  return Math.ceil((new Date(runAt).getTime() - Date.now()) / 1000);
}

function runMaintenanceTask({
  task,
  run,
}: {
  task: MaintenanceTask;
  run: () => Promise<unknown>;
}): Promise<void> {
  return runMaintenanceSpan({
    task,
    run: async () => {
      await run();

      return MAINTENANCE_OUTCOME.OK;
    },
  });
}

// Each maintenance task settles on its own. `waitUntil` keeps the isolate alive for the cron
// promise, so one rejection could cut off a sibling task. This never rejects, so the
// `Promise.all`s below are safe.
async function runMaintenanceSpan({
  task,
  run,
}: {
  task: MaintenanceTask;
  run: () => Promise<MaintenanceOutcome>;
}): Promise<void> {
  await withSpan({
    name: MAINTENANCE_SPAN_NAME,
    run: async (span) => {
      span.setAttribute(TASK_ATTRIBUTE, task);

      try {
        span.setAttribute(OUTCOME_ATTRIBUTE, await run());
      } catch (error) {
        console.error(`handleSchedulerCron: ${MAINTENANCE_TASK_LABELS[task]} failed`, error);
        recordSpanException({ span, error });
        span.setAttribute(OUTCOME_ATTRIBUTE, MAINTENANCE_OUTCOME.FAILED);
      }
    },
  });
}

// Settle trial reservations abandoned by a crash or ambiguous Stripe failure against Stripe (never
// a bare TTL delete, which would reopen user-level trial farming). Imported lazily so the sweep's
// server-only graph never loads on billing-disabled deployments.
async function runBillingMaintenance(now: Date): Promise<void> {
  if (!isBillingConfigured()) {
    return;
  }

  await runMaintenanceTask({
    task: "trial_reservation_recovery",
    run: async () => {
      const { settleStaleTrialReservations } = await import("@/lib/teams/trial-subscription");
      await settleStaleTrialReservations({ now });
    },
  });
}

// The queue drops a resume job after its last retry, so a daily scan enqueues each stopped chain again.
async function runEuWithdrawalMaintenance({ env, now }: { env: Env; now: Date }): Promise<void> {
  if (!EU_WITHDRAWAL_ENABLED || !isBillingConfigured()) {
    return;
  }

  await runMaintenanceSpan({
    task: "eu_withdrawal_maintenance",
    run: async () => {
      const claimed = await claimPacedRun({
        kv: env.KV_STORE,
        task: EU_WITHDRAWAL_RECOVERY_TASK,
        now,
        intervalMinutes: EU_WITHDRAWAL_RECOVERY_INTERVAL_MINUTES,
      });
      if (!claimed) {
        return MAINTENANCE_OUTCOME.SKIPPED_NOT_CLAIMED;
      }

      await runMaintenanceTask({
        task: "eu_withdrawal_resume_recovery",
        run: async () => {
          const { recoverStalledWithdrawals } = await import("@/lib/billing/eu-withdrawal-recovery");
          await recoverStalledWithdrawals({ now });
        },
      });

      return MAINTENANCE_OUTCOME.DISPATCHED;
    },
  });
}

// OAuth maintenance: provider GC, CIMD mirror pruning, and the renewal of verified clients' KV
// records. Each settles separately. The deadlines are days long and the provider sweep costs two KV
// list calls, so KV holds the last run and most 5-minute ticks skip it.
async function runOAuthMaintenance({ env, now }: { env: Env; now: Date }): Promise<void> {
  await runMaintenanceSpan({
    task: "oauth_maintenance",
    run: async () => {
      const claimed = await claimPacedRun({
        kv: env.KV_STORE,
        task: OAUTH_MAINTENANCE_TASK,
        now,
        intervalMinutes: OAUTH_MAINTENANCE_INTERVAL_MINUTES,
      });

      if (!claimed) {
        return MAINTENANCE_OUTCOME.SKIPPED_NOT_CLAIMED;
      }

      const {
        pruneExpiredUnverifiedCimdOAuthApps,
        purgeExpiredOAuthData,
        renewVerifiedOAuthClients,
      } = await import(
        "@/lib/oauth/oauth-maintenance"
      );

      await Promise.all([
        runMaintenanceTask({
          task: "oauth_expired_cimd_prune",
          run: () => pruneExpiredUnverifiedCimdOAuthApps(now),
        }),
        runMaintenanceTask({
          task: "oauth_expired_data_purge",
          run: () => purgeExpiredOAuthData(now),
        }),
        runMaintenanceTask({
          task: "oauth_verified_client_renewal",
          run: () => renewVerifiedOAuthClients(now),
        }),
      ]);

      return MAINTENANCE_OUTCOME.DISPATCHED;
    },
  });
}

// Data retention: delete rows whose lifetime ended. Access rules do not change, so this only frees
// storage and keeps dead personal data for less time. Paced like the OAuth sweeps. Each table
// settles separately, so one failure does not skip the other.
async function runRetentionMaintenance({ env, now }: { env: Env; now: Date }): Promise<void> {
  await runMaintenanceSpan({
    task: "retention_maintenance",
    run: async () => {
      const claimed = await claimPacedRun({
        kv: env.KV_STORE,
        task: RETENTION_TASK,
        now,
        intervalMinutes: RETENTION_SWEEP_INTERVAL_MINUTES,
      });

      if (!claimed) {
        return MAINTENANCE_OUTCOME.SKIPPED_NOT_CLAIMED;
      }

      const {
        purgeExcessCmsEntryVersions,
        purgeExpiredAdminAlerts,
        purgeExpiredApiKeys,
        purgeExpiredTeamInvitations,
        purgeOrphanedR2Objects,
      } = await import("@/lib/maintenance/retention");
      const bucket = env.R2_BUCKET;

      await Promise.all([
        runMaintenanceTask({ task: "expired_api_key_purge", run: () => purgeExpiredApiKeys(now) }),
        runMaintenanceTask({
          task: "expired_team_invitation_purge",
          run: () => purgeExpiredTeamInvitations(now),
        }),
        runMaintenanceTask({
          task: "expired_admin_alert_purge",
          run: () => purgeExpiredAdminAlerts(now),
        }),
        // The write path caps history per save, so this only drains entries left over the cap by a
        // save that predates the cap or by a prune that failed post-commit.
        runMaintenanceTask({
          task: "excess_cms_version_purge",
          run: () => purgeExcessCmsEntryVersions(),
        }),
        // Skipped rather than failed where the deployment has no bucket bound: the CMS media feature
        // is optional, and a missing binding is a configuration choice, not an error. The same for
        // the sweep flag, which a fork turns off when it writes objects the app never records.
        ...(bucket && R2_ORPHAN_SWEEP_ENABLED
          ? [runMaintenanceTask({
              task: "orphaned_r2_object_purge",
              run: () => purgeOrphanedR2Objects({ bucket, kv: env.KV_STORE, now }),
            })]
          : []),
      ]);

      return MAINTENANCE_OUTCOME.DISPATCHED;
    },
  });
}

// Every tick, not paced: a missed heartbeat and a lost push job are both found within 5 minutes.
// The push job module is already in this graph through `job-handlers.ts`, so only heartbeats is lazy.
async function runAlertDeliveryMaintenance(now: Date): Promise<void> {
  await Promise.all([
    runMaintenanceTask({
      task: "heartbeat_sweep",
      run: async () => {
        const { runHeartbeatSweep } = await import("@/lib/heartbeats/heartbeats");
        await runHeartbeatSweep({ now });
      },
    }),
    runMaintenanceTask({
      task: "admin_alert_push_sweep",
      run: () => runAdminAlertPushSweep({ now }),
    }),
  ]);
}

export async function handleSchedulerCron({
  env,
  now = new Date(),
}: {
  env: Env;
  now?: Date;
}): Promise<number> {
  const queue = env.SCHEDULER_QUEUE;
  const scheduledJobsCount = await dispatchScheduledJobsToQueue({ queue, now });

  // Error-isolated per task, so the sweeps run concurrently and neither can take the other — or
  // the queue dispatch above — down with it.
  await Promise.all([
    runBillingMaintenance(now),
    runEuWithdrawalMaintenance({ env, now }),
    runOAuthMaintenance({ env, now }),
    runRetentionMaintenance({ env, now }),
    runAlertDeliveryMaintenance(now),
  ]);

  return scheduledJobsCount;
}

export async function handleSchedulerQueue(batch: MessageBatch<ScheduledQueueMessage>): Promise<void> {
  for (const message of batch.messages) {
    await withSpan({
      name: JOB_SPAN_NAME,
      run: async (span) => {
        if (span.isTraced) {
          span.setAttributes(getJobSpanAttributes(message));
        }

        span.setAttribute(OUTCOME_ATTRIBUTE, await processSchedulerMessage({ message, span }));
      },
    });
  }
}

async function processSchedulerMessage({
  message,
  span,
}: {
  message: Message<ScheduledQueueMessage>;
  span: Span;
}): Promise<JobOutcome> {
  try {
    const secondsUntilRun = getSecondsUntilRunAt(message.body.runAt);

    if (secondsUntilRun > 0) {
      message.retry({
        delaySeconds: Math.min(secondsUntilRun, getSchedulerQueueDelayLimitSeconds()),
      });
      return JOB_OUTCOME.DEFERRED;
    }

    await runScheduledJob({ ...message.body, attempts: message.attempts });
    message.ack();
    return JOB_OUTCOME.ACKED;
  } catch (error) {
    console.error("Scheduled job failed", {
      error,
      messageId: message.id,
      type: message.body.type,
      attempts: message.attempts,
    });
    recordSpanException({ span, error });

    // Only the last attempt alerts: an earlier failure can still succeed on a retry.
    const failedJobAlert = isLastQueueAttempt(message.attempts) ? selectFailedJobAlert(message) : null;
    if (failedJobAlert) {
      await recordAdminAlert(failedJobAlert);
    }

    message.retry({
      delaySeconds: getRetryDelaySeconds(message.attempts),
    });
    return JOB_OUTCOME.RETRIED;
  }
}

function getJobSpanAttributes(message: Message<ScheduledQueueMessage>): Record<string, string | number> {
  const { jobType, emailTemplate } = readJobLabels(message);
  const attributes: Record<string, string | number> = {
    [JOB_TYPE_ATTRIBUTE]: jobType,
    [ATTEMPTS_ATTRIBUTE]: message.attempts,
  };

  if (emailTemplate !== null) {
    attributes[EMAIL_TEMPLATE_ATTRIBUTE] = emailTemplate;
  }

  return attributes;
}

// An email send has no user id in its payload, so its alert is one row for each template and day.
// Null for a push job: its alert would start a new push job, so a push that stays down would feed
// itself. The log line and the span above still show the failure.
function selectFailedJobAlert(message: Message<ScheduledQueueMessage>): RecordAdminAlertParams | null {
  const { jobType, emailTemplate } = readJobLabels(message);

  if (jobType === SCHEDULED_JOB_TYPES.ADMIN_ALERT_PUSH) {
    return null;
  }

  if (emailTemplate !== null) {
    return {
      kind: "email_send_failed",
      subjectId: null,
      occurrenceId: emailTemplate,
      details: { template: emailTemplate, attempts: message.attempts },
      dedupeWindow: ADMIN_ALERT_DEDUPE_WINDOWS.DAY,
    };
  }

  return {
    kind: "scheduled_job_failed",
    subjectId: jobType,
    details: { jobType, attempts: message.attempts },
    dedupeWindow: ADMIN_ALERT_DEDUPE_WINDOWS.DAY,
  };
}

// Reads the payload defensively: it is unvalidated here, and a throw would skip the retry below.
// `emailTemplate` is null for a job that is not an email send.
function readJobLabels(message: Message<ScheduledQueueMessage>): { jobType: string; emailTemplate: string | null } {
  const { payload, type } = message.body as { payload?: unknown; type?: unknown };
  const jobType = toKnownValue({ value: type, known: KNOWN_JOB_TYPES });

  if (type !== SCHEDULED_JOB_TYPES.EMAIL_SEND) {
    return { jobType, emailTemplate: null };
  }

  const template = typeof payload === "object" && payload !== null && "template" in payload
    ? payload.template
    : undefined;

  return { jobType, emailTemplate: toKnownValue({ value: template, known: KNOWN_EMAIL_TEMPLATES }) };
}

function toKnownValue({ value, known }: { value: unknown; known: ReadonlySet<string> }): string {
  return typeof value === "string" && known.has(value) ? value : UNKNOWN_ATTRIBUTE_VALUE;
}

type JobOutcome = typeof JOB_OUTCOME[keyof typeof JOB_OUTCOME];
type MaintenanceTask = keyof typeof MAINTENANCE_TASK_LABELS;
type MaintenanceOutcome = typeof MAINTENANCE_OUTCOME[keyof typeof MAINTENANCE_OUTCOME];
