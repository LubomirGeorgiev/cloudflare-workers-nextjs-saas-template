# Admin alerts

An admin alert is an error or a warning that a staff member must act on. Staff see the list in the
admin panel and mark each alert as read. The code is in `src/lib/admin-alerts/`. The rows are in the
`admin_alert` D1 table.

This app records most alerts itself. A machine can also send an alert, or a heartbeat ping, with an
ingest key. The heartbeat code is in `src/lib/heartbeats/`. A new alert also goes to the devices and
the inboxes of the admins. The push and email code is in `src/lib/push/`.

## What an alert is not

An admin alert is not a copy of the console logs. Record an alert only when a person can do
something about it: refund a dispute, contact a team, fix a job. Do not record an alert for a
refusal, a rate limit, or a retry that will succeed. The logs and traces already hold those.

One row holds each `dedupeKey`. A repeat adds 1 to `count`, sets `lastSeenAt`, and reopens a read
alert. So the list stays short when the same failure occurs many times. A new row and a reopen
also send a push. See [Push and email notifications](#push-and-email-notifications).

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
   `severity`, one `subjectType`, a `source`, and an English `title`. The admin panel is not
   translated.
2. Next to the log line that already records the failure, call one of the record functions in
   [How to record an alert](#how-to-record-an-alert).
3. Pass only numbers and short codes in `details`. Never pass user content, email addresses, or
   error text.

Set `source` to `internal` when this app finds the failure. Set it to `external` when a machine
outside the app reports it. Each device has one switch for each source.

Set `severityFromSender: true` only when the caller must pick the severity of each row. Only
`external_alert` has it now. The `severity` in the registry is then the fallback.

A device stores the kinds that it does not get. So a new kind is on for each device that has its
source on.

A new subject type also needs its admin page in `SUBJECT_HREFS` in
`src/lib/admin-alerts/alert-rules.ts`. The type check fails until you add it.

## How to record an alert

`src/lib/admin-alerts/record-admin-alert.ts` has three record functions. Each one takes the same
parameters. Use the function that matches the caller:

| Function | Use it when | Example |
| --- | --- | --- |
| `recordAdminAlertInBackground` | A request records a diagnostic alert, and the response must not wait for D1. | `stripe_webhook_failed`, `payment_failed`, `external_alert_cap_reached` |
| `recordAdminAlertOrThrow` | The alert is the only effect of the event. A lost alert is a lost event, so the sender must retry. | `dispute_opened`, `external_alert`, `heartbeat_failed`, `heartbeat_recovered` |
| `recordAdminAlert` | A queue consumer or a cron handler records the alert and then does its own retry. | `scheduled_job_failed`, `heartbeat_missed` |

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

`recordAdminAlert` takes a `severity` only for a kind with `severityFromSender`. The type of
`RecordAdminAlertParams` refuses it for the other kinds, and `selectAlertSeverity` in
`alert-rules.ts` ignores it at runtime. A repeat stores the severity of the last occurrence.

After the D1 write, `recordAdminAlert` enqueues one `admin-alert.push` job when the write starts a
new delivery: a new row, or a repeat that reopens a read row. A repeat of an unread row enqueues no
job. The write and a read of the row before it go in one D1 batch, so the decision sees the row
that the write changed. A failed enqueue only writes a log line. It does not change the result.

`recordAdminAlertInBackground` passes the write to `runInBackground`, with `ADMIN_ALERT_LOG_EVENT`
as the operation name. It returns at once.

`recordAdminAlertOrThrow` throws an `Error` with `STORE_FAILED_MESSAGE` when the write failed. The
message is fixed, because `recordAdminAlert` already logged the failure with its error name.
`handleDisputeCreated` uses it for `dispute_opened`: the webhook answers 500, and Stripe sends the
event again. Otherwise it resolves a value of `RECORD_ADMIN_ALERT_RESULTS`: `stored` or `refused`.

Only `recordAdminAlertOrThrow` takes an `insertGuard`: a SQL condition on a new row, such as a cap.
The write then becomes `INSERT ... SELECT ... WHERE <guard>`, so the check and the write are one
statement. A false guard writes nothing, also no repeat, so a guard must let a repeat of an
existing row pass. The guard gets the dedupe key for that. A false guard resolves `refused` and
logs no store failure. The ingest cap uses it (`withinUnreadCap`).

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
`app.admin_alert.record` sets `app.admin_alert.outcome` to `ok`, `refused` (an insert guard stopped
the write), or `upstream_error`. A refused alert still writes its log line, because the log line
comes before the write.

When the push job cannot go into the queue, the module writes a line with
`event: "admin_alert_push_enqueue_failed"`, `provider: "queue"`, `operation: "send"`, `kind`, and
`errorName`. The alert is stored, and the push sweep sends the job later.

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

The purge deletes the comments of each expired alert in the same D1 batch as the alert. Each
batch deletes the comments of the ids that still match the rule, so an alert that a repeat
reopened keeps its comments.

## Admin API and MCP

The internal admin API has nine alert operations for staff, in `src/api/admin/routes/alerts.ts`.
Each one calls the services in `src/lib/admin-alerts/admin-alerts.ts` and `alert-comments.ts`.

| Method | Path | operationId | Scope |
| --- | --- | --- | --- |
| GET | `/api/admin/v1/alerts` | `adminListAlerts` | `admin:alerts:read` |
| GET | `/api/admin/v1/alerts/unread-count` | `adminCountUnreadAlerts` | `admin:alerts:read` |
| GET | `/api/admin/v1/alerts/{alertId}` | `adminGetAlert` | `admin:alerts:read` |
| POST | `/api/admin/v1/alerts/{alertId}/read` | `adminMarkAlertRead` | `admin:alerts:write` |
| POST | `/api/admin/v1/alerts/read-all` | `adminMarkAllAlertsRead` | `admin:alerts:write` |
| GET | `/api/admin/v1/alerts/{alertId}/comments` | `adminListAlertComments` | `admin:alerts:read` |
| POST | `/api/admin/v1/alerts/{alertId}/comments` | `adminAddAlertComment` | `admin:alerts:write` |
| PATCH | `/api/admin/v1/alerts/{alertId}/comments/{commentId}` | `adminEditAlertComment` | `admin:alerts:write` |
| DELETE | `/api/admin/v1/alerts/{alertId}/comments/{commentId}` | `adminDeleteAlertComment` | `admin:alerts:write` |

It also has two ingest operations for machines, in `src/api/admin/routes/ingest.ts`:

| Method | Path | operationId | Scope |
| --- | --- | --- | --- |
| POST | `/api/admin/v1/alerts` | `adminIngestAlert` | `admin:alerts:ingest` |
| POST | `/api/admin/v1/heartbeats/{name}` | `adminPingHeartbeat` | `admin:alerts:ingest` |

The alert scopes are separate from `admin:read` and `admin:write`. A key or an OAuth grant with
only the broad scopes cannot call an alert operation. The caller must also be an admin now. Give
the alert scopes to a key on the `/admin/api` page. An OAuth client can also ask for
`admin:alerts:read` and `admin:alerts:write`, and an admin approves them on the consent screen.

`admin:alerts:ingest` is a machine scope. `src/lib/api/admin-scopes.ts` holds its rules:

- It must be the only scope of its key. `createAdminApiKey` refuses a mix (`mixesIngestScope`).
- OAuth never grants it. `clampAdminScopesForConsent` keeps only the operator scopes
  (`isAdminOperatorScope`). The consent screen shows the dropped scope to an admin as a scope for
  API keys only.
- An ingest key can read nothing. Each other operation answers 403 `FORBIDDEN`. The admin MCP
  session and the internal document need an operator scope (`assertAnyAdminPrincipal`), so they
  also answer 403.
- The ingest operations accept only an API key. An OAuth access token gets 403 `FORBIDDEN`.
- The admin MCP server has no tool for the ingest operations (`isReachable` in `src/mcp/admin.ts`).
- The `WWW-Authenticate` challenge and the resource metadata of the internal surface name only the
  operator scopes (`ADMIN_OPERATOR_SCOPE_NAMES`).

The list takes the filters in [The alert list](#the-alert-list), `cursor`, and `limit`. The admin
page opens on `unread`, because those alerts need an action. Each item has `teamId`, `count`,
`adminUrl`, and `alertUrl`. `adminUrl` is the absolute URL of the admin page of the subject.
`alertUrl` is the absolute URL of the alert page, `/admin/alerts/{alertId}`, with its comments.
`adminGetAlert` returns one item by its id. A mark records the caller as the reader. An unknown
`alertId` returns `NOT_FOUND`.

To mark one alert read, send the `count` that you saw: `{"count": 3}`. The update matches that
count. When a new occurrence changed it, the alert stays unread and the API returns 409 with
`CONFLICT`. List the alerts again, then retry with the new count. The admin page shows a toast and
refreshes the list. A retry on an alert that is already read returns `alreadyRead: true`.

To mark many alerts read, name the target: `{"severity": "all"}`, `{"severity": "error"}`, or
`{"severity": "warning"}`. The body can also take the list filters `source`, `kind`, `subjectId`,
`comments`, `lastSeen`, and `q`, with the same values and rules as the list query. Then only the
unread alerts that match all of them change. `mentions_me` means the user of the credential. The
body takes no `state`, `teamId`, or `cursor`. The body is a strict object. An empty body, an
unknown target, a value that is not valid, or an unknown key returns `INPUT_PARSE_ERROR` and
changes nothing.

The admin MCP server at `/mcp/admin` has one tool for each staff operation. Each tool has the same
name as its operationId. A session shows only the tools for the scopes that the credential holds.

## The alert list

The admin page `/admin/alerts` and `adminListAlerts` read the same list through `listAdminAlerts`
in `src/lib/admin-alerts/admin-alerts.ts`. The list order is unread first, then the newest
`lastSeenAt`, then `id`. All filters apply together (AND). The page and the API use the same query
names:

| Name | Values | Rule |
| --- | --- | --- |
| `state` | `unread`, `read`, `all` | The read state. The API default is `all`. The page default is `unread`. |
| `severity` | `error`, `warning` | One severity. No value means both. |
| `teamId` | A team id | The alerts of one team. API only. |
| `source` | `internal`, `external` | The source of the kind in `ADMIN_ALERT_KINDS`. A stored kind that the registry no longer has counts as internal. |
| `kind` | A kind name | One kind. With a `source` of another kind, the list is empty. |
| `subjectId` | A subject id | `subjectId = <value>`. The page calls this filter **Machine**. |
| `comments` | `any`, `has`, `mentions_me` | `has`: the alert has a comment. `mentions_me`: a comment of the alert mentions the viewer. |
| `lastSeen` | `24h`, `7d`, `30d` | `lastSeenAt` is inside the window. No value means any time. |
| `q` | Text, at most 100 characters | The search. See below. |

"Me" is the admin on the page, or the user of the API credential.

The **Machine** select lists the ingest keys and the heartbeat checks that are the subject of a
stored alert (`listAdminAlertMachines`). It does not use the list of live keys, because a revoked
or deleted key, or a key of another admin, can still have alerts. A key or a check that is gone
shows as **Deleted** with its id. The query sorts keys and checks together by name, and puts the
gone ones last. `ADMIN_ALERT_MACHINES_MAX` (1000) bounds the query. It is far above a real count,
so it only stops a runaway list.

The search trims `q`, and then checks the length. A blank `q` is no search. An alert matches when
any one of these matches:

- `id` or `subjectId` is equal to `q`.
- Each word of `q` is the start of a word in the title of the kind. For example, "miss" matches
  "Heartbeat missed", but "issed" does not. The match runs in code, and adds `kind IN (...)`.
- A name or a value in `details` holds `q`, such as the `code` of an external alert.
- The name of the ingest key, or the name of the heartbeat check, holds `q`.
- The body of a comment holds `q`. A mention token holds a user id, so a name does not match it.

The text matches use LIKE without regard to case. SQLite `LIKE` folds case only for the ASCII
letters A to Z. So "É" does not match "é", and other non-ASCII letters match only in the same case.
The title match runs in code and folds all case. `escapeLikePattern` in `src/utils/escape-like.ts`
escapes `%` and `_`, so they match only themselves. The retention sweep keeps the table small, so
the search needs no index and no FTS table.

D1 refuses a LIKE pattern over 50 bytes, and the query then fails. So `containsLikePattern` cuts
the text to its longest start that fits: 48 ASCII characters, fewer when the text has escapes or
non-ASCII letters. A longer `q` can then match more rows. The `id`, `subjectId`, and title matches
use the full `q`.

`selectAlertListFilter` in `src/lib/admin-alerts/alert-list-filter.ts` holds the rules: the kinds
of a source, the kinds that match the text, the window cutoff, and the escaped pattern. A change of
a filter on the page drops the cursor, and sends the latest search text with it.

**Mark all read** follows these filters. It marks only the unread alerts that match the severity
and the other filters of the page. The state filter does not apply, and the button does not show
on the Read list. The button sends the filters from the same nuqs state as the filter bar, so it
also sends search text that is still in the debounce. With a filter other than state and severity
(`hasNarrowingAlertFilter`), the label is "Mark N matching read". Otherwise it is "Mark all read
(N)".

N is a preview of the mutation. `countAdminAlertsToMarkRead` and `markAllAdminAlertsRead` use one
condition, `bulkReadCondition`, which calls the same `alertListCondition` as the list. The update
uses a subquery for the ids, because an UPDATE cannot join the key name for the search. An alert
that arrives after the page load and matches the filters also changes. The button has no cutoff
for it.

## Send alerts from a machine

A machine, such as a backup server, sends an alert with `POST /api/admin/v1/alerts`. The alert
has the kind `external_alert`. Its subject is the ingest key.

### Create an ingest key

1. Open `/admin/api` and click **Create internal key**.
2. Select only `admin:alerts:ingest`. The picker then clears and locks the other scopes.
3. Create the key. Copy the secret: the page shows it only once. The expiry stays at
   **Never expires**, and you cannot change it. `createAdminApiKey` refuses an ingest key with an
   expiry. An expired key would make every check of its machine miss at the same time.
4. On the machine, create the file `/etc/alerts/auth.header` with one line:
   `Authorization: Bearer <key>`.
5. Make the user that runs the job the owner of the file. Then run
   `chmod 600 /etc/alerts/auth.header`.

The key works only while the admin who made it is an admin. A demotion revokes the internal keys of
that admin.

### Rotate an ingest key

An ingest key never expires, so rotate it by hand. Each check accepts pings only from its own key.
Pause the checks first, so the change cannot record a missed alert:

1. Create a new ingest key.
2. On `/admin/heartbeats`, pause each check of the machine.
3. On the machine, put the new key in `/etc/alerts/auth.header`.
4. Edit each paused check, select the new key, and resume the check. A resume restarts its clock.
5. On `/admin/api`, revoke the old key.

Alerts that the machine sent with the old key keep the old key as their subject.

### Send an alert

```sh
curl -fsS -m 10 --retry 3 -X POST \
  -H @/etc/alerts/auth.header \
  -H 'content-type: application/json' \
  -d '{"severity":"error","code":"backup.failed","details":{"exit_code":2}}' \
  https://<host>/api/admin/v1/alerts
```

`-H @file` reads the header from the file, so the key is not in the command line or the shell
history. It needs curl 7.55 or later.

The body is a strict JSON object. It holds short codes and numbers only, and no free text:

| Field | Rule |
| --- | --- |
| `severity` | Required. `error` or `warning`. |
| `code` | Required. A short code that names the failure, such as `backup.failed`. It matches `^[a-z0-9_.-]{1,64}$`. |
| `occurrenceId` | Optional. The id of one incident, with the same rule as `code`. |
| `dedupeWindow` | Optional. `day`: the first alert of each UTC day opens a new row. |
| `details` | Optional. At most 15 entries. Each name matches the `code` rule. Each value is a finite number or a short code with the same rule. `code` is a reserved name. |

Without `occurrenceId`, all alerts of one key and one code are one row. A repeat adds 1 to its
`count` and marks it unread again. With `occurrenceId`, each incident gets its own row. The server
adds `code` to the stored `details`. `selectExternalAlert` in
`src/lib/admin-alerts/external-alert-rules.ts` holds these rules.

Send the body with `Content-Type: application/json`. A body without a JSON content type gets 400
`INPUT_PARSE_ERROR`.

### The response

The route answers 200 with `{"recorded": true}` only after D1 stored the alert. The other answers:

| Status | `code` | Cause |
| --- | --- | --- |
| 400 | `INPUT_PARSE_ERROR` | The body breaks a rule in the table above. |
| 400 | `BAD_REQUEST` | The query string holds a value that looks like an API key, and the request has a valid bearer header. |
| 401 | `NOT_AUTHORIZED` | The key is missing, wrong, revoked, or expired. This includes a key in the query string with no bearer header. |
| 403 | `FORBIDDEN` | The key does not hold `admin:alerts:ingest`, or the caller sent an OAuth token. |
| 429 | `RATE_LIMITED` | The key passed the rate limit, or the key is at the unread cap. |
| 5xx | | The write failed. Send the same request again. |

A retry is safe. A repeat of the same alert only adds to its `count`. `--retry 3` in the example
retries a 5xx.

### Limits

- **Rate limit.** Each key can send 60 requests in 60 seconds to the two ingest operations
  (`RATE_LIMITS.ADMIN_ALERT_INGEST` in `src/utils/with-rate-limit.ts`). More requests get 429 with a
  `retry-after` header. The rate-limit headers of an ingest response show this bucket.
- **Unread cap.** When a key has 50 unread `external_alert` rows, the route refuses an alert that
  opens a new row with 429 and records nothing (`EXTERNAL_ALERT_UNREAD_CAP_PER_KEY`). A repeat of an
  unread row of the key still passes, because it only adds to the `count` of that row. The cap is
  a condition of the insert itself (`withinUnreadCap` in
  `src/lib/admin-alerts/ingest-external-alert.ts`), so two requests at the same time cannot both
  take the last free slot. The route records one internal warning, `external_alert_cap_reached`,
  with a daily window, so a flood makes one row each day. Read some alerts of the key to let it
  send again.

### Why POST only and header only

A URL goes into access logs, proxy logs, and browser history. So a key in the query string is a
leaked key. The ingest routes refuse such a request with 400 and change nothing. Revoke that key and
create a new one.

A request with the key in the query string and no `Authorization` header gets 401 instead. The
OAuth provider in the Worker entrypoint refuses a request with no bearer token before the ingest
route runs. The request changes nothing in both cases.

A GET request must not change data, because link previews, crawlers, and caches can send it. So
both ingest operations are POST only.

## Heartbeat checks

A heartbeat check watches a scheduled job. The job pings the check after each run. When no ping
comes in time, staff get an alert.

### Create a check

Open `/admin/heartbeats` and click **New check**. Set these fields:

| Field | Rule |
| --- | --- |
| Name | Unique. The same rule as an alert `code`: `^[a-z0-9_.-]{1,64}$`. A name of only dots is refused. The name is one segment of the ping URL. |
| Interval | The time between two runs, in seconds. From 60 seconds to 31 days. |
| Grace time | The extra wait before the alert, in seconds. From 60 seconds to 7 days. |
| Key | One of your live internal keys whose only scope is `admin:alerts:ingest`. |

Only the key of a check can ping it. The picker and the create rule read the same list of keys
(`listPingKeys` in `src/lib/heartbeats/heartbeat-checks.ts`). A deployment can have at most 200
checks (`HEARTBEAT_CHECKS_MAX`). The create insert counts the checks in the same statement, so two
creates at the same time cannot pass the cap. When the key of a check is gone, revoked, or expired,
the page shows it, and no ping can reach the check. A delete of a check keeps its alerts.

### Send a ping

After a successful run, the job sends a POST with no body:

```sh
curl -fsS -m 10 --retry 3 -X POST -H @/etc/alerts/auth.header https://<host>/api/admin/v1/heartbeats/<name>
```

After a failed run, the job can send the exit code:

```sh
curl -fsS -m 10 --retry 3 -X POST -H @/etc/alerts/auth.header -H 'content-type: application/json' \
  -d '{"status":"fail","exitCode":1}' https://<host>/api/admin/v1/heartbeats/<name>
```

- No body, or `{"status":"ok"}`, is a success. An empty body is a success also with
  `Content-Type: application/json`.
- `{"status":"fail"}` is a failure. `exitCode` is optional and is a 32-bit integer.

The route answers 200 with `{"received": true}` only after D1 stored the ping. An unknown name and
a check of another key both get 404 `NOT_FOUND`, so a key cannot find the names of other checks.
The rate limit, the 400 for a key in the query string, and the 5xx retry rule are the same as for
an alert. The page shows the exact commands for each check.

### States

`selectHeartbeatState` in `src/lib/heartbeats/heartbeat-rules.ts` gives the state that the page
shows. The clock of a check starts at the last ping. Before the first ping, it starts at
`createdAt`. After a resume, it starts at `resumedAt` when that is later. The deadline is the start
of the clock plus the interval plus the grace time (`selectHeartbeatDeadline`).

| State | When |
| --- | --- |
| `paused` | Staff paused the check. This state comes first. |
| `missed` | The check has an open missed incident (`missedAt`), or the time is past the deadline. |
| `failed` | The last ping was `fail`, and no `ok` ping came after it (`failedAt`). |
| `never` | The check has no ping yet, and the time is inside its first window. |
| `up` | The last ping is inside the interval. |
| `late` | The time is past the interval, but inside the grace time. |

The Heartbeats item in the admin sidebar shows the number of checks in the `missed` or `failed`
state (`selectDownHeartbeatCount`). It uses the same state as the page, so it shows a missed check
before the cron records the alert. The Alerts badge counts only the unread alert rows.

### When each kind is recorded

| Kind | When |
| --- | --- |
| `heartbeat_missed` | The 5-minute cron (`runHeartbeatSweep`) finds an active check past its deadline with no open missed incident. A check with no ping is missed at `createdAt` plus the interval plus the grace time. The alert can come up to 5 minutes after the deadline. |
| `heartbeat_failed` | A `fail` ping arrives on an active check. The alert is recorded at once. |
| `heartbeat_recovered` | An `ok` ping arrives on a check in the `missed` or `failed` state. The `missed` alert stays unread. |

The incident rule: each missed incident gets one row and one push. The start of a missed incident
is the deadline, in whole seconds (`selectMissedIncidentStart`). The sweep records the alert first,
and then sets `missedAt` to that start. When the alert write fails, `missedAt` stays null, and the
next sweep records the alert with the same occurrence id. A repeat only adds to the `count` of the
row. The sweep reads all checks in pages, so it also covers checks above a lowered cap.
`heartbeat_missed` and `heartbeat_recovered` use the occurrence id `<checkId>:<start>`, with the
start of the incident in epoch milliseconds. For a recovery from `missed`, the start is `missedAt`.
For a recovery from `failed`, it is `failedAt`. When both are set, `missedAt` wins.
`heartbeat_failed` uses the check id and a daily window. So a job that fails on each run makes one
row each day.

A ping writes the check first, with a version guard (`updateCounter`), and then the alert. When a
pause or another ping changes the check first, the ping reads the check again, and records no alert
for the old state. An `ok` ping keeps the incident open until the recovery alert is stored, so the
retry after a failed alert write still finds it. Then it ends the incident.

The local runtime has no scheduler. So `pnpm dev` and `pnpm preview` run each cron of
`wrangler.jsonc` at its real time themselves, through the Miniflare trigger
`/cdn-cgi/local/scheduled` (`tools/local-cron.ts`). Each run writes a `[local-cron]` line to the
server output. To run the sweep at once, call the trigger yourself:

```sh
curl "http://localhost:3000/cdn-cgi/local/scheduled?cron=*/5+*+*+*+*"
```

### Pause and resume

A pause stops the alerts of the check. A paused check stores each ping and records no alert, and
the sweep skips it. A resume restarts the clock at the time of the resume, so the paused time does
not count as missed. A resume does not end an open incident. The next `ok` ping ends it.

## Comments and mentions

Staff discuss an alert on its page, `/admin/alerts/{alertId}`. Build the path with
`selectAdminAlertPath` in `src/lib/admin-alerts/alert-rules.ts`, and the absolute URL with
`selectAdminAlertUrl` in `alert-links.ts`. The push, the alert email, and `alertUrl` all open
this page.

The services are in `src/lib/admin-alerts/alert-comments.ts`. The admin page calls them through
the actions in `admin/_actions/admin-alert-comment-actions.ts`, and the API calls them directly:

- Each live admin can add a comment. Only the author can edit or delete it: another admin gets
  `FORBIDDEN`. A comment ID under another alert gets `NOT_FOUND`.
- An edit sets `editedAt`. A delete removes the row for good.
- A comment holds at most 4000 characters (`ADMIN_ALERT_COMMENT_BODY_MAX_LENGTH`). An alert holds
  at most 200 comments (`ADMIN_ALERT_COMMENTS_PER_ALERT_MAX`). The insert checks the cap in SQL, so
  two adds at the same time cannot pass it. The next add gets `CONFLICT`.
- `admin_alert_comment.alertId` has no foreign key. The retention purge deletes the comments with
  their alert (see Retention).

### Mentions

A mention is the token `@[<userId>]` in the body, such as `@[usr_abc123]`. The rules are in
`src/lib/admin-alerts/alert-mentions.ts`, which the server and the browser both import:
`formatMentionToken`, `parseMentionedUserIds`, and `renderCommentSegments`.

- The body stores the token, never the name. The page shows the current name of each mentioned
  live admin. A token of a user who is not a live admin shows as plain text, with no name or id.
- A comment can mention at most 20 admins (`ADMIN_ALERT_COMMENT_MENTIONS_MAX`). A new mention must
  be a live admin from `listMentionableAdmins`. Otherwise the write gets `BAD_REQUEST` and names the
  refused tokens (`selectRefusedMentions`).
- An edit keeps a mention that the comment already had, also when that user is no longer an admin.

### Who gets a notification

`selectCommentRecipients` in `src/lib/admin-alerts/alert-comment-rules.ts` holds the rule. A new
comment notifies the mentioned users and the earlier commenters on the alert. An edit notifies only
the mentions that it added (`selectAddedMentions`). The author never gets a notification.

The write enqueues one `admin-alert-comment.notify` job after the comment is stored. A failed
enqueue is logged and does not fail the write. The job carries the comment id, the event, the added
mentions, and a delivery version. `processAdminAlertCommentNotifyJob` in
`src/lib/push/alert-comment-notify-job.ts` runs it:

1. It loads the comment and its alert. It stops when one of them is gone.
2. It resolves the recipients at send time, and keeps only live admins. So a demoted or banned
   admin gets nothing, also for a job that is already in the queue.
3. It sends a push to each device with **Comments and mentions** on (`shouldPushCommentToDevice`).
   The severity level and the kind switches of the device do not apply.
4. It enqueues an `admin-alert-comment` email for each admin with **Email me about comments and
   mentions** on (`hasCommentEmailOptIn`). The email job checks the opt-in again at send time.
5. It throws to retry only when each device send failed for a reason that can pass later
   (`shouldRetryAlertPush`).

A push or an email says who commented or mentioned you, and on which alert. It never holds the
comment text. The push tag is the comment id, so a retry replaces the notification on the device.
The email dedupe key holds the comment id, the delivery version, and the user id
(`buildCommentEmailDedupeKey`), so a retry does not send a second email. The alert push job and the
comment job share the send loop in `src/lib/push/push-delivery.ts`.

## Push and email notifications

An admin can get each alert as a Web Push on a device, and each error alert as an email. Set them
up on `/admin/notifications`. Each admin sees and changes only their own devices.

### When a push goes out

`admin_alert.pushedAt` is null while no job has claimed the current occurrence:

- A new row starts with `pushedAt` null.
- A repeat that reopens a read alert sets `pushedAt` to null.
- A repeat of an unread alert keeps the value.

`recordAdminAlert` enqueues one `admin-alert.push` job only when the write starts a new delivery: a
new row or a reopen. A repeat of an unread alert enqueues nothing, also before the first delivery.
It enqueues the job also when push is not set up, because the job also sends the emails.

The job carries the alert id and a delivery version: the enqueue time in whole seconds
(`enqueueAdminAlertPushes` in `src/lib/scheduler/enqueue.ts`).

`processAdminAlertPushJob` in `src/lib/push/alert-push-job.ts` runs the job:

1. It loads the alert. It stops when the alert is gone or read.
2. It claims the occurrence. On the first attempt, one conditional update sets `pushedAt` to the
   delivery version where `pushedAt` and `readAt` are null. A job that changes no row stops. So two
   jobs for one occurrence deliver once. A retry continues only when `pushedAt` still holds its own
   version. A null value on a retry means a reopen or a first attempt that stopped before its claim:
   the job of the reopen or the sweep sends that one.
3. It loads the devices of live admins (`isLiveAdminUser`). It filters them with
   `shouldPushToDevice` in `src/lib/push/push-rules.ts`.
4. It sends the pushes, 10 at a time. When push is not set up, it sends none.
5. For an error alert, it enqueues one `admin-alert` email for each recipient.
6. It throws to retry only when the device sends failed (see below).

Because the claim comes first, a job for an old occurrence cannot mark a reopened occurrence as
delivered: the reopen sets `pushedAt` to null, and the old job only continues its own version.

The push sweep runs in the 5-minute cron (`runAdminAlertPushSweep`). It enqueues the job again for
each unread alert with `pushedAt` null, a `lastSeenAt` in the last 24 hours, and a `firstSeenAt` at
least 2 minutes ago. It uses `firstSeenAt`, because frequent repeats keep `lastSeenAt` young and a
lost job would never come back. A reopen has an old `firstSeenAt`, so the sweep can enqueue a second
job for it. The claim stops that job. One run enqueues at most one queue batch
(`QUEUE_MESSAGES_PER_SEND`, 100 jobs). The sweep does nothing when push is not set up and no admin
opted in to email.

The notification shows the severity, the kind title, and the `code` or `check` detail only. It
never shows other details. Its tag is the alert id, so a second send of the same alert replaces the
first one on the device. The `Topic` header is a hash of the tag, so the push service also replaces
an undelivered copy, whatever the length of the tag. A click opens the alert page,
`/admin/alerts/{alertId}`.

### Device settings

Each device is one push subscription of one admin. Two tables hold a device:

- `push_subscription` holds the subscription: the endpoint, the keys, the name, and the delivery
  health. Its `channel` column says which service worker made it (`PUSH_CHANNELS`). The admin page
  makes `admin` devices. A future user-facing push can use `user` devices in the same table.
- `admin_push_device_setting` holds the alert settings of one `admin` device. The save writes both
  rows in one D1 batch, and a delete of the device deletes its settings (`ON DELETE CASCADE`).

The admin code reads and deletes only `admin` devices. Before you add a writer of `user` devices,
guard the admin save: its upsert targets the unique endpoint and sets `channel` to `admin`, so today
it would take over a `user` row with the same endpoint. A reclaim of an unverified account
(`reclaimUnverifiedUser`) deletes the devices of every channel. Each device has these settings:

| Setting | Values |
| --- | --- |
| Device name | A name that you pick. |
| Severity level | **Off**, **Errors only**, or **Errors and warnings**. |
| Internal | On or off. The alerts that this app finds: billing, jobs, email. |
| External | On or off. The alerts and heartbeats from your machines. |
| Kinds | One switch for each kind. The device stores the kinds that are off. |
| Comments and mentions | On or off. On by default. The comment pushes; see Comments and mentions. |

A device gets an alert only when the severity, internal, external, and kind settings allow it. A
new device gets all alerts. **Send test** sends a test notification past the settings, and it stores the result as the alert
pushes do (`storePushResults`): the card shows when the push service last accepted a push. **Remove device** deletes the subscription. One admin
can have at most 20 devices (`PUSH_DEVICES_PER_ADMIN_MAX`). The insert checks this cap, so two saves
at the same time cannot pass it. The server accepts only endpoints on the known push services
(`isAllowedPushEndpoint`).

Each control saves only its own field. A kind switch sends one kind and its new state, and the
server changes that one kind in SQL. Thus two browser tabs do not overwrite each other.

### Email for errors

The **Email me about error alerts** switch is off by default. An admin who turns it on gets one
email for each pushed error alert, internal or external. The email does not need a device with
push, and it works when push is not set up or when every device send fails. The `admin-alert`
template in `src/utils/email.tsx` is English only, like the admin panel. It holds the push text and
a link to the alert page.

The **Email me about comments and mentions** switch is also off by default. It controls the
`admin-alert-comment` email only, which has no comment text.

The recipient rule is in `src/lib/push/alert-email-recipients.ts`: a live admin who opted in and has
an address. The push job lists the user ids. The queue message holds the user id, not the address.
The email job reads the address, the live admin role, and the opt-in again at send time
(`loadAlertEmailAddress`). So a demotion, a ban, or an opt-out stops an email that is still in the
queue. The span outcome is then `skipped_not_recipient`.

Each email has a dedupe key for the occurrence and the recipient (`buildAlertEmailDedupeKey`):
the alert id, the delivery version, and the user id. A retry of the push job enqueues the email
again, and the email job skips a key that it already sent (`sendEmailJob`). The KV marker is
best-effort dedupe, not a claim.

The emails go through the one local-mode gate of `src/utils/email.tsx`. In local mode, the gate
logs each email that the recipient check lets through and queues nothing.

### Retries and gone devices

The job throws, so that the queue retries it, only when both are true (`shouldRetryAlertPush`):

- The alert had at least one target device.
- Each device send failed for a reason that can pass later: no answer, a timeout, 429, or a 5xx.

The rule reads the device results only. The email goes out before the rule, and its dedupe key
stops a second send on the retry. A failed email enqueue also throws, and the retry sends the
pushes again. The tag stops a duplicate on the device.

When the queue drops the job after its last attempt, `pushedAt` keeps the claim, so the sweep does
not send the occurrence again. The worker logs the failure and records it on the span. It records no
`scheduled_job_failed` alert for an `admin-alert.push` job: that alert would start another push job,
so a push that stays down would feed itself.

`sendWebPush` returns a typed `refusal` when it sends nothing (`WEB_PUSH_REFUSALS`): push is not set
up, the endpoint is not on the allowlist, the payload is too large, or the device keys are bad. The
push job adds `vapid_signing_failed` when the VAPID keys are bad. A refusal never retries. The
failure log line lists the refusals.

A push service answers 404 or 410 for a device that unsubscribed. The job then deletes that device.
**Send test** does the same.

### Demotion

When staff demote an admin, `setUserRole` deletes the `admin` devices and the email choice of that user in
the same D1 batch as the role write (`adminNotificationCleanupStatements` in
`src/lib/push/admin-notification-cleanup.ts`). Devices of other channels stay. So a former admin gets
no more alerts. The job also
reads the role of each owner at send time, so a banned admin gets nothing.

### Set up push

Push is off while one of the three VAPID variables is empty. The settings page then names the
missing variables.

1. Generate a VAPID key pair:

   ```sh
   node -e 'const k=require("node:crypto").generateKeyPairSync("ec",{namedCurve:"prime256v1"}).privateKey.export({format:"jwk"});const b=(s)=>Buffer.from(s,"base64url");console.log("VAPID_PUBLIC_KEY="+Buffer.concat([Buffer.from([4]),b(k.x),b(k.y)]).toString("base64url"));console.log("VAPID_PRIVATE_KEY="+k.d)'
   ```

2. Set `VAPID_PUBLIC_KEY` to the first value.
3. Set `VAPID_PRIVATE_KEY` to the second value. It is a secret.
4. Set `VAPID_SUBJECT` to a `mailto:` address or an https URL where a push service can reach you.

In production, store all three values as Worker secrets: run `wrangler secret put` for each name.
`wrangler.jsonc` has no `keep_vars`, so a deploy deletes a plain variable that you set in the
dashboard. For local work, put the three values in `.env`. Keep a copy of the key pair in a password
manager, because you cannot read a Worker secret back.

Do not change the key pair after admins enable devices. When the browser key of a device differs
from the server key, the settings page shows **Repair push on this device**. The repair subscribes
again with the new key, and it saves a new device with the default settings. The old device row
stays until its next push gets 404 or 410, and then the push job deletes it.

### Enable push on a device

On a desktop browser or Android, open `/admin/notifications` and tap **Enable on this device**.
The browser asks for permission only after this tap.

On iPhone and iPad, Web Push works only in an app on the Home Screen, from iOS 16.4:

1. Open the admin panel in Safari.
2. Tap Share, then tap Add to Home Screen.
3. Open the installed app from the Home Screen.
4. Go to Notifications and tap **Enable on this device**.

The admin layout links the web app manifest at `/admin.webmanifest?locale=<locale>`
(`src/app/admin.webmanifest/route.ts`). The manifest uses `display: "standalone"`. Its `start_url`
and `scope` are the admin path of the locale, such as `/admin` or `/es/admin`. The service worker
is `public/admin-push-sw.js`, with the same scope.

Known limit: the service worker scope is per locale. When an admin changes the locale and enables
push again on the same device, the device gets a second entry. Remove the old entry.

## Kinds

| Kind | Severity | Subject type | Source | Title |
| --- | --- | --- | --- | --- |
| `stripe_webhook_failed` | error | `system` | internal | Stripe webhook failed |
| `scheduled_job_failed` | error | `scheduled_job` | internal | Scheduled job failed |
| `payment_failed` | warning | `team` | internal | Payment failed |
| `dispute_opened` | error | `team` | internal | Dispute opened |
| `paid_subscription_canceled` | warning | `team` | internal | Paid subscription canceled |
| `email_send_failed` | warning | `system` | internal | Email send failed |
| `external_alert` | The sender picks it. The fallback is warning. | `ingest_key` | external | External alert |
| `external_alert_cap_reached` | warning | `ingest_key` | internal | External alert cap reached |
| `heartbeat_missed` | error | `heartbeat_check` | external | Heartbeat missed |
| `heartbeat_failed` | error | `heartbeat_check` | external | Heartbeat failed |
| `heartbeat_recovered` | warning | `heartbeat_check` | external | Heartbeat recovered |

Each kind has one call site:

| Kind | Call site | Subject id | Occurrence id and window |
| --- | --- | --- | --- |
| `stripe_webhook_failed` | `handleWebhook` in `src/app/api/stripe/webhook/route.ts`, when a handler throws and the route answers 500 | None | The event type, and the UTC day |
| `scheduled_job_failed` | `processSchedulerMessage` in `src/lib/scheduler/worker.ts`, on the last queue attempt of a job that is not an email send | The job type | None, and the UTC day |
| `email_send_failed` | `processSchedulerMessage`, on the last queue attempt of an email send job, in place of `scheduled_job_failed` | None. The job payload has no user id | The email template, and the UTC day |
| `payment_failed` | `handleStripeEvent` in `src/utils/stripe-webhook-handler.ts`, on `invoice.payment_failed` | The team | The invoice id |
| `dispute_opened` | `handleDisputeCreated` in `src/utils/stripe-webhook-handler.ts`, on `charge.dispute.created` | The team, or none when no team owns the customer | The dispute id. `details` also holds `disputeId` |
| `paid_subscription_canceled` | `handleStripeEvent`, on `customer.subscription.deleted`, when the subscription did not end in its trial | The team | The subscription id |
| `external_alert` | `ingestExternalAlert` in `src/lib/admin-alerts/ingest-external-alert.ts`, on `adminIngestAlert` | The ingest key | `<keyId>:<code>`, plus `:<occurrenceId>` when the sender sends one. The UTC day when the sender sends `dedupeWindow: "day"`. `details` also holds `code` |
| `external_alert_cap_reached` | `ingestExternalAlert`, when the key is at the unread cap | The ingest key | None, and the UTC day. `details` holds `cap` |
| `heartbeat_missed` | `runHeartbeatSweep` in `src/lib/heartbeats/heartbeats.ts`, from the 5-minute cron | The check | `<checkId>:<missedAt>`. `details` holds `check` |
| `heartbeat_failed` | `recordHeartbeatPing` in `src/lib/heartbeats/heartbeats.ts`, on a `fail` ping | The check | The check id, and the UTC day. `details` holds `check` and `exitCode` |
| `heartbeat_recovered` | `recordHeartbeatPing`, on an `ok` ping to a missed or failed check | The check | `<checkId>:<start of the incident>`. `details` holds `check` |

A Stripe retry of the same event adds to the `count` of its row and opens no new row. A new
invoice, dispute, or subscription opens a new row. `selectSubscriptionEventAlert` and
`selectDisputeAlert` in `src/utils/stripe-webhook-alerts.ts` hold the rules. `selectFailedJobAlert`
in `src/lib/scheduler/worker.ts` holds the scheduler rule. An earlier queue attempt records no
alert, because a retry can still succeed.

`selectExternalAlert` and `selectExternalAlertCapAlert` in
`src/lib/admin-alerts/external-alert-rules.ts` hold the ingest rules. `selectHeartbeatMissedAlert`,
`selectHeartbeatFailedAlert`, and `selectHeartbeatRecoveredAlert` in
`src/lib/heartbeats/heartbeat-rules.ts` hold the heartbeat rules. The alerts page shows the `code`
and the key name of an external alert, and the check name of a heartbeat alert.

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
| `ingest_key` | `/admin/api`, the page that lists the internal keys |
| `heartbeat_check` | `/admin/heartbeats` |

The users list is the admin home page, `ADMIN_USERS_LIST_PATH` (`/admin`). `ADMIN_USERS_PATH`
(`/admin/users`) has only the page of one user, so a link to it without an id gives a 404.
