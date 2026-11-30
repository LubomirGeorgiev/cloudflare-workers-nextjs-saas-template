# Account suspension and the registration blocklist

Two staff features that are often confused. Keep them apart:

- **A ban stops an existing account.** `user.bannedAt` is set. The person loses every way to
  authenticate, and the teams they own lose their subscription.
- **A blocklist entry stops a new account.** A pattern in `banned_email` refuses account creation.
  It bans nobody.

Every enforcement point below follows this rule. A new pattern does not revoke access, and a ban
does not block a domain.

---

## 1. Where things live

| Area | File |
| --- | --- |
| The shared ban test | `src/lib/account/ban.ts` (`isBanned`, `assertNotBanned`) |
| Ban and unban services | `src/lib/admin/user-ban.ts` |
| Staff cancellation | `src/lib/admin/team-billing-admin.ts` |
| Pattern parser and matcher inputs | `src/utils/email-pattern.ts` |
| Blocklist read | `src/lib/auth/blocked-email-guard.ts` |
| Blocklist administration | `src/lib/admin/blocked-emails.ts` |
| Ban decision fields (shared by forms, actions, and routes) | `banDecisionFields` in `src/schemas/admin-users.schema.ts` |
| Internal API | `src/api/admin/routes/users.ts`, `src/api/admin/routes/blocked-emails.ts`, `src/api/admin/routes/teams.ts` |
| Admin panel | `admin/_components/users/user-ban-section.tsx`, `admin/blocked-emails/` |

---

## 2. State on `user`, history in `user_ban_event`

`user.bannedAt` is the enforcement flag. Every enforcement point reads it from a row that it
already loads, so no join is necessary.

`user_ban_event` is the history: one row per ban, one per unban. **Code does not update a row after
it writes the facts, and does not delete rows.** So a ban → unban → ban cycle keeps every round,
which abuse investigations need. Each row holds the internal reason, the external reason, the
actor, whether a notice was emailed, and how many subscriptions the ban cancelled.

Every read is limited by `USER_BAN_EVENT_PAGE_SIZE`.

---

## 3. The ban order, and why

`banUser` runs eight steps. Keep this order. A change to it causes bugs that tests do not easily
catch.

1. **Write `user.bannedAt` and append the `ban` event.** D1 has no transactions, so this write is
   durable before anything else runs. A later failure must not stop the steps after it. The write
   has the condition `bannedAt IS NULL` and returns the row it changed. So of two concurrent calls,
   only one writes the event and queues the notice.
2. **Revoke every API key.** All of them, not only the internal ones.
3. **Revoke every OAuth grant.**
4. **Revoke the pending invitations the banned user sent.** Otherwise their outstanding invites keep
   adding members to their team after the ban.
5. **Cancel the subscription of every team they own.** Never a team where they are only a member.
6. **Delete every KV session.** Delete, do not refresh. A refreshed session still authenticates.
7. **Purge the principal caches.** This must come after steps 2 and 3. In the other order, a
   snapshot rebuilt between the purge and the revocation stays valid until its TTL ends.
8. **Queue the notice, if staff asked for one.** This step is last and only queues, so it cannot
   fail the ban or announce a ban that did not happen.

Steps 2 through 5 each have their own `.catch`. A failure in one store must not skip another step
or step 7.

Step 8 reports the result of the queue write. A rejected write is `queue-failed`, not `queued`, and
sets no `noticeQueuedAt`. An event row must not claim a notice that will not be sent.

Step 5 counts a team as cancelled when Stripe cancelled it, or when Stripe failed and the retry job
was saved (queued, or left for the cron). If the retry job is not saved, nothing will cancel that
subscription. Then the team
counts in `subscriptionCancellationFailedCount`, and the log line has the subscription id. Only the
returned result has this count. No column stores it.

**A second ban repairs a failed cleanup.** Steps 2 through 7 are idempotent, so they run on every
`banUser` call, also for an account that is already banned. This is the only retry for a failed
cleanup step, because each step only logs its failure. A repeat writes no second event row and sends
no second notice. It returns `alreadyBanned: true` with the counts of the repeat pass.

KV is eventually consistent. Revocation is immediate at the data center that wrote it, and takes up
to about six minutes elsewhere: the 300-second snapshot TTL (`API_KEY_CACHE_TTL_SECONDS`, the same
as `OAUTH_GRANT_CACHE_TTL_SECONDS`) plus about 60 seconds for KV to propagate a delete. The admin UI
must say this.

---

## 4. What a ban does NOT do

Each item below is intentional.

- It does not delete the account. A ban is reversible. Erasure is a separate feature.
- It does not delete or rename the team, and it does not evict members.
- It does not deactivate the banned user's memberships. Deactivating is not cleanly reversible, so
  an unban could not tell which memberships it had turned off.
- It does not promote anyone to owner or transfer ownership. A silent privilege grant is worse
  than a frozen team.
- It does not refund anything. A cancellation is not a refund.
- It does not change `role`. Two checks keep a banned account from being an admin account:
  `banUser` refuses to ban an admin, and `setUserRole` refuses to promote a banned account. Staff
  can still demote a banned account. A self-ban is refused.
- It does not add the user's email to the blocklist. The ban form has a separate checkbox for that,
  which creates a normal `banned_email` row.

---

## 5. Enforcement chokepoints

A ban has effect only where code checks it. Every point fails closed.

| Point | File | Behavior |
| --- | --- | --- |
| Cookie session | `src/utils/auth.ts` | A snapshot carrying `bannedAt` is deleted and resolves to null, on the stored snapshot and on the one a version refresh rebuilds |
| Session write | `createSessionUnlessBanned` in `src/utils/auth.ts` | Re-reads D1 after the write, deletes the session, and refuses before the cookie is set |
| Password sign-in | `sign-in-auth.ts` | After the password verifies, then again in the session write |
| Passkey sign-in | `passkey-settings.actions.ts` | After the assertion verifies, then again in the session write |
| Google SSO | `google-callback.action.ts` | Both existing-account branches, then again in the session write |
| API keys | `src/utils/kv-api-key.ts` | Snapshot check plus the D1 rebuild path |
| OAuth grants | `src/utils/kv-oauth-grant.ts` | The same two checks |
| Admin surfaces | `src/lib/admin/admin-principal.ts` | `isLiveAdmin` reads the ban from the same row as the role |
| Role promotion | `setUserRole` in `src/lib/admin/users.ts` | Refuses to promote an account with `bannedAt` set |
| Password reset | `forgot-password`, `reset-password` | No link is sent; the consume step refuses |
| Email verification | `verify-email`, `send-verification` | Refused |

**Check the ban after the credential verifies, not before.** Then the refusal tells the caller
only what they already proved they know. `forgot-password` is the exception: it returns the same
neutral response in both cases, so it does not reveal the ban.

**Known race.** Every sign-in point writes its session through `createSessionUnlessBanned`. It
writes the session, reads `user.bannedAt` from D1 again, and on a ban deletes the session and
refuses before it sets a cookie. Step 6 deletes the sessions of a ban that comes after that read.
A gap stays between the two: KV list is eventually consistent, so step 6 can miss a session written
just before the list. That session authenticates until it expires. To close the gap, every cookie
request would need a live D1 read, which costs too much.

**Not checked:** `src/proxy.ts` and `worker-entrypoint.ts`. Neither has a database context, and
neither can read the session cookie.

---

## 6. Billing

Banning an owner cancels the subscription of every team they own, immediately. Ownership transfer is
not offered.

The cancel parameters come from `cancelParamsForStatus` (`src/constants/subscription-lifecycle.ts`).
The staff path reads the subscription status from Stripe first, because the team row can be stale.
The code sets both Stripe parameters, because the Stripe defaults are wrong for a subscription
that ran:

- `invoice_now` comes from the `invoiceOnCancel` value of the status in the lifecycle policy. A
  status that ran passes `true`, so the final invoice covers pending proration items and metered
  usage that is not yet invoiced. With both flags false, Stripe **deletes** pending prorations,
  which is money the customer owes. An `incomplete` subscription collected nothing, so it passes
  `false`.
- `prorate: false` keeps the Stripe default. `true` would credit the customer for unused time,
  which is a change of pricing policy.

**If a fork adds metered billing:** the ban and cancel paths must bill unbilled usage and must not
credit unused time. Do not use `clear_usage` on these paths.

The race and orphan cleanups (`convergeOnWinningCheckout`, `discardLosingTrial`,
`cancelOrphanIfPresent`) pass **no** flags. They cancel an `incomplete` subscription that the
customer did not use, and an invoice would bill for nothing. `settleRecordedSubscription`, the user
cancel action, and the staff path use `cancelParamsForStatus`. The EU withdrawal
(`src/lib/billing/eu-withdrawal.ts`) is the only cancel of a running subscription that passes
`WITHDRAWAL_CANCEL_PARAMS` (`invoice_now: false`). It refunds from the invoices that it read before
the cancel, and a final invoice would bill the consumer after the refund. See `docs/eu-withdrawal.md`.

The ban form must state these effects in plain words:

- Members of a cancelled team lose paid entitlements at once, even for a paid period. They stay in
  the team.
- The cancellation stops automatic collection of every **open invoice of that Stripe customer**,
  not only the subscription's invoices. The debt stays, but nothing collects it automatically.
  Finance turns `auto_advance` on again per invoice in the Stripe dashboard.
- The Stripe customer, its invoice history, and its saved cards all stay, so an unbanned team can
  subscribe again without a new customer.
- `trialUsedAt` stays set, so a ban-then-unban cycle cannot farm a second free trial.

A Stripe failure does not block the ban. The ban queues `billing.cancel-subscription`, which is
idempotent and treats `resource_missing` as done.

**The cancellation resets the staff limit overrides of the team.** The write that moves the team
row to the Free plan also removes every override in `team.limitOverrides`, except a restriction
below the Free value (`selectLimitOverridesReset` in `src/utils/entitlements.ts`). One other write
does the same reset: the slot release when Stripe no longer knows the subscription. Both writes
match the `limitOverrides` value they read, so a staff save that comes first is not lost. A banned
owner does not keep a custom deal. An unban does not restore the overrides. The log line
`team_limit_overrides_reset` has the old values, and staff set them again by hand.

---

## 7. Unban

Unban restores access. **It restores nothing else.**

| Thing | After unban |
| --- | --- |
| Sign-in | Works again |
| API keys | Still revoked. Create new ones. |
| OAuth grants | Still revoked. Re-consent in each client. |
| Sent invitations | Still revoked. Re-invite. |
| Team memberships | Intact (the ban does not change them) |
| Stripe subscription | Gone. The owner subscribes again by hand. |
| Free trial | Not available |
| Stripe customer, invoice history, saved cards | Intact |

The unban screen must show this table. The unban email names what the customer must set up again:
API keys, connected apps, and any cancelled subscription. Otherwise the customer finds a Free team
with broken integrations and opens a support ticket.

`unbanUser` reads `cancelledSubscriptionCount` from the latest `ban` event **before** it writes,
because the notice needs it to describe the billing state correctly.

---

## 8. The two reasons

Ban and unban each take a required **internal reason**, an optional **external reason**, and one
**"email the user"** checkbox, checked by default.

There is no "include the reason in the email" flag. Two fields replace it. **The notice payload
has no field for the internal reason**, so the internal reason cannot reach the email. To confirm,
search for `internalReason`: it must not appear in `src/utils/email.tsx` or in the payload union in
`src/lib/scheduler/jobs.ts`.

The field labels tell staff the difference, so keep them: "Internal reason — staff only, never
sent" and "Reason to send the user — this exact text appears in the email."

Staff often leave the external reason blank. The notice still says that the account was suspended
and points to support.

**The email is always in English.** This is an exception to the rule that customer-facing email
goes through the catalogs, with a row in every locale. Staff type the reason in English, and English
text inside translated text gives a mixed email that staff cannot review. Pass the literal
`BAN_EMAIL_LOCALE`, not `DEFAULT_LOCALE`. A fork can change its default locale, and this email stays
in English.

**One set of fields.** Both forms, both server actions, and both internal routes spread
`banDecisionFields`, so the `sendEmail` default is defined once.
`src/schemas/admin-users.schema.test.ts` checks it for each of them.

---

## 9. The blocklist pattern format

| Pattern typed by staff | `kind` | `value` | Matches |
| --- | --- | --- | --- |
| `spam@example.com` | `email` | `spam@example.com` | that one address |
| `*@example.com` | `domain` | `example.com` | any address at that domain |
| `*@*.example.com` | `domain-suffix` | `example.com` | that domain **and** every subdomain |

The parser refuses every other form: a bare domain, a partial local wildcard (`ad*@example.com`),
and a lone `*`. `domain-suffix` includes the apex, because staff mean "this company" when they type
it.

A match runs **one** D1 query. Every branch is an indexed equality lookup on
`banned_email_kind_value_unique`. A wildcard does not become a table scan or a `LIKE` prefix search.
`MAX_EMAIL_DOMAIN_LABELS` limits the candidate list, so a hostile address cannot control how many
values the query binds.

There is no KV cache. Sign-up already has `RATE_LIMITS.SIGN_UP`, so the query volume is small, and
every blocklist write would need to invalidate a cache.

---

## 10. Blocklist chokepoints

| Point | File | Behavior |
| --- | --- | --- |
| Password sign-up | `sign-up.actions.ts` | Refuse, after the captcha and before the account lookup |
| Passkey sign-up | `passkey-sign-up.actions.ts` | Refuse, at the same position |
| Google SSO | `google-callback.action.ts` | Refuse, **only** on the branch that creates a new user |
| Team invite send | `src/lib/teams/team-invite.ts` | Write nothing, send nothing, and return the usual `INVITE_SUCCESS` |
| Team invite accept | `src/lib/teams/team-invitation-accept.ts` | Refuse, for an entry added after the invite was sent |

The Google **link-by-email** branch does not check the blocklist. That account already exists, so
use a ban for it.

Every invite outcome returns the same success shape, so a caller cannot find out who has an
account. A blocklist refusal must keep this.

The refusal copy is neutral. It does not say "blocked" and does not name the pattern.

**A new entry does not ban an existing account.** The create dialog shows how many accounts match
and links to the filtered user list. Staff ban them one at a time, so one click cannot start an
unbounded write.
