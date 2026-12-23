# Operations

This document is for the person who runs a deployment. The code and the tests hold the rules for a change to the app.

## First deployment

1. Do the steps in "Things to change and customize before deploying to production" in [README.md](../README.md).
2. Create a D1 database, one KV namespace, an R2 bucket, and a queue. Write their IDs and names to [wrangler.jsonc](../wrangler.jsonc). Both KV bindings use the same namespace.
3. Set `account_id` and `vars.CLOUDFLARE_ACCOUNT_ID` to the same account.
4. Run `pnpm cf-typegen`. Then run `pnpm check:production`. It lists the template names, IDs, and domains that are left.
5. Set the secrets and the variables in the table below.
6. Push to `main`. GitHub Actions runs the checks, applies the migrations, and deploys.
7. Watch the run with `gh run watch`. If it fails, run `gh run view <run-id> --log-failed`.

If an agent does these steps, it must first show you the Cloudflare account and the GitHub repository, and wait for your approval. You type each secret into the prompt yourself.

### Secrets and variables

| Name | Place | Notes |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | GitHub secret and Worker secret | CI deploys with it. The app purges caches and reads the queue with it. |
| `CLOUDFLARE_ACCOUNT_ID` | GitHub variable and `vars` in `wrangler.jsonc` | Never a Worker secret: a secret and a var with one name make the deploy fail. |
| `CLOUDFLARE_ZONE_ID` | GitHub variable | Optional. CI purges the zone cache with it. |
| `NEXT_PUBLIC_*` | GitHub variables | The workflow sends each one to the build. |
| `TURNSTILE_SECRET_KEY` | Worker secret | Add the production host to the widget. |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Worker secrets | Billing is on only when both of these and `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` have a value. |
| `STRIPE_PRICE_*` | `vars` in `wrangler.jsonc` | The Worker reads them at run time. `pnpm stripe:setup` creates the prices. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | `vars` and Worker secret | The redirect URI is `https://<host>/sso/google/callback`. |
| `VAPID_*` | Worker secrets | See "Push alerts". |

Set a GitHub secret with `gh secret set <NAME>`, and a Worker secret with `pnpm wrangler secret put <NAME>`. `wrangler.jsonc` has no `keep_vars`, so a deploy deletes a plain variable that you set in the dashboard.

Create the API token at <https://dash.cloudflare.com/profile/api-tokens>. Use the template "Edit Cloudflare Workers", and limit it to one account and one zone. Then add these permissions:

- `Account`, Edit: AI Gateway, Workers AI, Queues, Vectorize, D1, Cloudflare Images, Workers KV Storage, Email Sending, Turnstile Sites
- `Zone`: Cache Purge

### Settings that only the dashboard has

- **Email Sending**: add the subdomain `notifications.<host>` to the production zone. Send mail from it.
- **Early Hints**: turn it on under Speed > Optimization > Content Optimization. No code can turn it on.
- **Stripe webhook**: add `charge.dispute.created` and `refund.failed` to an endpoint that exists. `pnpm stripe:setup --with-webhook https://<host>/api/stripe/webhook` adds them only to a new endpoint.

## Caches

- After a rollback, run "Purge Edge HTML Cache" on the admin System page. A rollback serves the copies of the older build again.
- To check that a publish purges, look at the `app.cms.cdn_purge` span. Its outcome must be `ok` with a `tag_count` above 0. `head_sampling_rate` can hide a trace.
- The admin System page must show a **Run** button for "Purge Cloudflare CDN Cache". If it does not, check the account ID and the API token.

## D1 read replication

Replication is off by default. To turn it on, open the database in the dashboard and select Settings > Enable Read Replication. Measure it together with `placement.mode`, because both solve the same problem.

To turn it off, set `REPLICA_SESSION_CONSTRAINT` in `src/db/index.ts` to `"first-primary"`. Then turn it off in the same dashboard setting.

If a page shows an old row after a publish, purge the CMS cache tag again. A replica can lag when the cache fills.

## Merge template migrations into a fork

Each `snapshot.json` holds the whole schema. An upstream snapshot does not know the tables of the fork, so a plain merge makes the next `pnpm db:generate` create them again.

1. Keep each upstream `migration.sql` and directory name.
2. Change only `snapshot.json`. Apply the change of each migration to the newest snapshot of the fork, oldest first.
3. Take each change from the template branch, not from the snapshot of the fork with the same ID. A wrong base fails without a message.
4. Point `prevIds` to the new parent. Keep the upstream `id`.
5. Run `drizzle-kit check`, `pnpm db:generate`, and `pnpm test:e2e`. No drift must remain.

The migration test permits more than one new migration while a merge is in progress. For a squash merge, run the unit tests with `ALLOW_MULTIPLE_MIGRATIONS=1` before you commit.

## Where a fork adds its own API

| File | Use |
| --- | --- |
| `src/api/index.ts` | Mount your routers in `registerCustomRoutes` |
| `src/lib/api/scopes.ts` | Add scopes |
| `src/mcp/tool-overrides.ts` | Rename, describe, or hide a tool |
| `src/mcp/index.ts` | Add tools with no REST route in `registerCustomTools` |
| `src/constants/agent-clients.ts` | Change the list of agent clients |

For an OAuth client that you trust, use a Client ID Metadata Document, or create the client yourself with `createClient()`. Do not trust a client because its name or logo looks right. The client wrote both.

## Alerts from a machine

1. Open `/admin/api` and create an internal key with only the scope `admin:alerts:ingest`. The page shows the key one time.
2. On the machine, write one line to `/etc/alerts/auth.header`: `Authorization: Bearer <key>`. Then run `chmod 600` on the file.
3. Send an alert:

   ```sh
   curl -fsS -m 10 --retry 3 -X POST -H @/etc/alerts/auth.header -H 'content-type: application/json' \
     -d '{"severity":"error","code":"backup.failed","details":{"exit_code":2}}' https://<host>/api/admin/v1/alerts
   ```

To watch a job, create a check on `/admin/heartbeats`. The job then sends a POST to `/api/admin/v1/heartbeats/<name>`. After a failure it can send `{"status":"fail","exitCode":1}`.

An ingest key does not expire. To change it, create a key and pause the checks of the machine. Replace the file, select the new key in each check, and resume the checks. Then revoke the old key.

## Push alerts

1. Create a VAPID key pair:

   ```sh
   node -e 'const k=require("node:crypto").generateKeyPairSync("ec",{namedCurve:"prime256v1"}).privateKey.export({format:"jwk"});const b=(s)=>Buffer.from(s,"base64url");console.log("VAPID_PUBLIC_KEY="+Buffer.concat([Buffer.from([4]),b(k.x),b(k.y)]).toString("base64url"));console.log("VAPID_PRIVATE_KEY="+k.d)'
   ```

2. Set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` as Worker secrets. The subject is a `mailto:` address or an https URL.
3. Keep a copy of the pair. You cannot read a Worker secret back, and a new pair makes each admin repair their device.
4. Open `/admin/notifications` and tap **Enable on this device**. On an iPhone or iPad, first add the admin panel to the Home Screen and open it from there.

## EU withdrawal, before you sell in the EU

- Give the legal text to a lawyer. The code cannot check it.
- Replace the default `isConsumerCustomer` with a flag that only staff can set. A customer can change the tax ID and the address in the Stripe portal.
- Add an alert for each log event below. The first five need work by staff.

| Log event | Meaning |
| --- | --- |
| `eu_withdrawal_refund_needs_staff` | The flow stopped. Finish the refund by hand. |
| `eu_withdrawal_refund_failed` | Stripe could not pay the refund. Use another path. |
| `eu_withdrawal_refund_overdue` | No refund after 14 days, which is the legal limit. |
| `eu_withdrawal_resume_gave_up` | No refund after 30 days. |
| `eu_withdrawal_receipt_no_recipient` | The user has no email address. Send the receipt by hand. |
| `eu_withdrawal_step_failed` | A step failed. The resume job tries again. |
| `eu_withdrawal_resume_recovered` | The daily scan started a lost job again. |
| `eu_withdrawal_resume_recovery_failed` | The daily scan could not start a lost job. |
| `eu_withdrawal_recovery_truncated` | The scan read its page limit. The rest waits a day. |
| `eu_withdrawal_offer_failed` | Stripe failed, so the billing page hid the button. |
| `eu_order_confirmation_read_failed` | The confirmation used its send time and counted the customer as an EU consumer. |

## Cursor Cloud

- Use Node 24: `nvm use 24`. The default Node of the VM is older than `engines` in `package.json` permits.
- Run `CLOUDFLARE_VITE_FORCE_LOCAL=true pnpm dev`. Without it, the remote email binding waits for a Cloudflare login and stops.
- Open `http://localhost:3000`, not `127.0.0.1`.
