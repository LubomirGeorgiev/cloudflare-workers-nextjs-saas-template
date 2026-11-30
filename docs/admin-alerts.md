# Admin alerts

An admin alert is an error or a warning that a staff member must act on. Staff see the list in the
admin panel and mark each alert as read. The code is in `src/lib/admin-alerts/`. The rows are in the
`admin_alert` D1 table.

## What an alert is not

An admin alert is not a copy of the console logs. Record an alert only when a person can do
something about it: refund a dispute, contact a team, fix a job. Do not record an alert for a
refusal, a rate limit, or a retry that will succeed. The logs and traces already hold those.

One row holds each `dedupeKey`. A repeat adds 1 to `count`, sets `lastSeenAt`, and reopens a read
alert. So the list stays short when the same failure occurs many times.

## The dedupe key

`buildAlertDedupeKey` in `src/lib/admin-alerts/alert-rules.ts` builds the key from the kind, one
id, and an optional window:

- The id is the `occurrenceId` when the caller passes one. Pass it when one subject can have more
  than one incident, for example two disputes of one team. Each incident then gets its own row,
  and a replay of the same incident adds to its `count`.
- Without an `occurrenceId`, the id is the `subjectId`, or `-` when the subject has no id.
- `subjectId` always sets the link to the admin page. The key uses it only when there is no
  `occurrenceId`.
- With `dedupeWindow: "day"`, the first event of each UTC day opens a new row.

## Details

`details` holds the values of the last occurrence. A repeat with `details` replaces the stored
value. A repeat without `details` keeps the stored value. `boundAlertDetails` bounds each write, so
the stored value always has the same bounds.

## How to add a kind

1. Add one entry to `ADMIN_ALERT_KINDS` in `src/lib/admin-alerts/alert-kinds.ts`. Give it a
   `severity`, one `subjectType`, and an English `title`. The admin panel is not translated.
2. Next to the log line that already records the failure, call one of the record functions in
   [How to record an alert](#how-to-record-an-alert).
3. Pass only numbers and short codes in `details`. Never pass user content, email addresses, or
   error text.

A new subject type also needs its admin page in `SUBJECT_HREFS` in
`src/lib/admin-alerts/alert-rules.ts`. The type check fails until you add it.

## How to record an alert

`src/lib/admin-alerts/record-admin-alert.ts` has three record functions. Each one takes the same
parameters. Use the function that matches the caller:

| Function | Use it when | Example |
| --- | --- | --- |
| `recordAdminAlertInBackground` | A request records a diagnostic alert, and the response must not wait for D1. | `stripe_webhook_failed`, `payment_failed` |
| `recordAdminAlertOrThrow` | The alert is the only effect of the event. A lost alert is a lost event, so the sender must retry. | `dispute_opened` |
| `recordAdminAlert` | A queue consumer or a cron handler records the alert and then does its own retry. | `scheduled_job_failed` |

```ts
import {
  recordAdminAlert,
  recordAdminAlertInBackground,
  recordAdminAlertOrThrow,
} from "@/lib/admin-alerts/record-admin-alert";

// In a request: the response does not wait for the alert.
recordAdminAlertInBackground({ kind: "payment_failed", subjectId: teamId, occurrenceId: invoice.id, teamId });

// The alert is the only effect: a failed write throws, and the sender retries.
await recordAdminAlertOrThrow(selectDisputeAlert({ dispute, teamId }));

// In a queue consumer or a cron handler: await it.
await recordAdminAlert({ kind: "scheduled_job_failed", subjectId: jobType, details: { attempts } });
```

`recordAdminAlert` never rejects. It writes the log line before its first `await`, so the log line
exists even when the D1 write fails. It resolves `true` when D1 stored the row and `false` when the
write failed.

`recordAdminAlertInBackground` passes the write to `runInBackground`, with `ADMIN_ALERT_LOG_EVENT`
as the operation name. It returns at once.

`recordAdminAlertOrThrow` throws an `Error` with `STORE_FAILED_MESSAGE` when the write failed. The
message is fixed, because `recordAdminAlert` already logged the failure with its error name.
`handleDisputeCreated` uses it for `dispute_opened`: the webhook answers 500, and Stripe sends the
event again.

Do not use `recordAdminAlertOrThrow` in a `catch` that must still run a retry. The scheduler worker
awaits `recordAdminAlert` and then calls `message.retry`, so a store failure cannot skip the retry.

A unit test that mocks `record-admin-alert.ts` replaces the full module. Use
`mockRecordAdminAlertModule` from `tests/fixtures/admin-alert-mock.ts`. It routes the two other
functions through your `recordAdminAlert` mock, as the real module does.

## The log line

Each alert writes one JSON line. An error uses `console.error`. A warning uses `console.warn`.

```json
{"event":"admin_alert","kind":"payment_failed","severity":"warning","subjectType":"team","subjectId":"team_...","teamId":"team_...","details":{"attemptCount":2}}
```

When the D1 write fails, the module writes a second line with `event: "admin_alert_store_failed"`,
`provider: "d1"`, `operation: "upsert"`, `kind`, and `errorName`. The span
`app.admin_alert.record` sets `app.admin_alert.outcome` to `ok` or `upstream_error`.

To find the alerts in production, run `cf o11y telemetry query` and filter on `event = admin_alert`.
To find the failed writes, filter on `event = admin_alert_store_failed`. Run
`cf o11y telemetry query --help` to see the filter syntax.

## Retention

The retention sweep in `src/lib/scheduler/worker.ts` deletes expired alerts every 6 hours. The task
is `expired_admin_alert_purge`. It calls `purgeExpiredAdminAlerts` in
`src/lib/maintenance/retention.ts`, which uses the same delete loop as the other purges there. The
rule is `isExpiredAdminAlert` in `src/lib/admin-alerts/admin-alerts.ts`, built from
`selectExpiredAlertCutoffs` in `alert-rules.ts`. It compares `lastSeenAt` with these cutoffs:

| State | Severity | Deleted after |
| --- | --- | --- |
| Read | Any | 90 days |
| Unread | Warning | 180 days |
| Unread | Error | Never. An unread error stays until staff read it. |

## Admin API and MCP

The internal admin API has four alert operations, in `src/api/admin/routes/alerts.ts`. Each one
calls the service in `src/lib/admin-alerts/admin-alerts.ts`.

| Method | Path | operationId | Scope |
| --- | --- | --- | --- |
| GET | `/api/admin/v1/alerts` | `adminListAlerts` | `admin:alerts:read` |
| GET | `/api/admin/v1/alerts/unread-count` | `adminCountUnreadAlerts` | `admin:alerts:read` |
| POST | `/api/admin/v1/alerts/{alertId}/read` | `adminMarkAlertRead` | `admin:alerts:write` |
| POST | `/api/admin/v1/alerts/read-all` | `adminMarkAllAlertsRead` | `admin:alerts:write` |

The alert scopes are separate from `admin:read` and `admin:write`. A key or an OAuth grant with
only the broad scopes cannot call an alert operation. The caller must also be an admin now. Give
the alert scopes to a key on the `/admin/api` page. An OAuth client can also ask for them, and an
admin approves them on the consent screen.

The list takes `severity`, `teamId`, `state` (default `all`), `cursor`, and `limit`. The admin
page opens on `unread`, because those alerts need an action. Each item has `teamId`, `count`, and
`adminUrl`, the absolute URL of the admin page of the subject. A mark records the caller as the
reader. An unknown `alertId` returns `NOT_FOUND`.

To mark one alert read, send the `count` that you saw: `{"count": 3}`. The update matches that
count. When a new occurrence changed it, the alert stays unread and the API returns 409 with
`CONFLICT`. List the alerts again, then retry with the new count. The admin page shows a toast and
refreshes the list. A retry on an alert that is already read returns `alreadyRead: true`.

To mark many alerts read, name the target: `{"severity": "all"}`, `{"severity": "error"}`, or
`{"severity": "warning"}`. The body is a strict object. An empty body, an unknown target, or an
unknown key returns `INPUT_PARSE_ERROR` and changes nothing.

The admin MCP server at `/mcp/admin` has one tool for each operation. Each tool has the same name
as its operationId. A session shows only the tools for the scopes that the credential holds.

## Kinds

| Kind | Severity | Subject type | Title |
| --- | --- | --- | --- |
| `stripe_webhook_failed` | error | `system` | Stripe webhook failed |
| `scheduled_job_failed` | error | `scheduled_job` | Scheduled job failed |
| `payment_failed` | warning | `team` | Payment failed |
| `dispute_opened` | error | `team` | Dispute opened |
| `paid_subscription_canceled` | warning | `team` | Paid subscription canceled |
| `email_send_failed` | warning | `system` | Email send failed |

Each kind has one call site:

| Kind | Call site | Subject id | Occurrence id and window |
| --- | --- | --- | --- |
| `stripe_webhook_failed` | `handleWebhook` in `src/app/api/stripe/webhook/route.ts`, when a handler throws and the route answers 500 | None | The event type, and the UTC day |
| `scheduled_job_failed` | `processSchedulerMessage` in `src/lib/scheduler/worker.ts`, on the last queue attempt of a job that is not an email send | The job type | None, and the UTC day |
| `email_send_failed` | `processSchedulerMessage`, on the last queue attempt of an email send job, in place of `scheduled_job_failed` | None. The job payload has no user id | The email template, and the UTC day |
| `payment_failed` | `handleStripeEvent` in `src/utils/stripe-webhook-handler.ts`, on `invoice.payment_failed` | The team | The invoice id |
| `dispute_opened` | `handleDisputeCreated` in `src/utils/stripe-webhook-handler.ts`, on `charge.dispute.created` | The team, or none when no team owns the customer | The dispute id. `details` also holds `disputeId` |
| `paid_subscription_canceled` | `handleStripeEvent`, on `customer.subscription.deleted`, when the subscription did not end in its trial | The team | The subscription id |

A Stripe retry of the same event adds to the `count` of its row and opens no new row. A new
invoice, dispute, or subscription opens a new row. `selectSubscriptionEventAlert` and
`selectDisputeAlert` in `src/utils/stripe-webhook-alerts.ts` hold the rules. `selectFailedJobAlert`
in `src/lib/scheduler/worker.ts` holds the scheduler rule. An earlier queue attempt records no
alert, because a retry can still succeed.

`pnpm stripe:setup --with-webhook` subscribes a new endpoint to `charge.dispute.created`. The script
does not change an endpoint that exists. For an endpoint that exists, add the event in the Stripe
dashboard.

The subject types link to these admin pages:

| Subject type | Page |
| --- | --- |
| `team` | `/admin/teams/<subjectId>`, or `/admin/teams` without an id |
| `user` | `/admin/users/<subjectId>`, or the users list without an id |
| `scheduled_job` | `/admin/jobs` |
| `system` | `/admin/system` |

The users list is the admin home page, `ADMIN_USERS_LIST_PATH` (`/admin`). `ADMIN_USERS_PATH`
(`/admin/users`) has only the page of one user, so a link to it without an id gives a 404.
