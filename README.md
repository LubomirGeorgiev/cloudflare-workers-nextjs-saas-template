# Cloudflare Workers SaaS Template

[![.github/workflows/deploy.yml](https://github.com/LubomirGeorgiev/cloudflare-workers-nextjs-saas-template/actions/workflows/deploy.yml/badge.svg)](https://github.com/LubomirGeorgiev/cloudflare-workers-nextjs-saas-template/actions/workflows/deploy.yml)

# [Live Demo](https://nextjs-saas-template.lubomirgeorgiev.com/sign-up)
# [Github Repo](https://github.com/LubomirGeorgiev/cloudflare-workers-nextjs-saas-template)

This is a SaaS template for Cloudflare Workers. It uses Vinext on Vite to run a Next.js App Router application directly on Cloudflare Workers.

## What is Vinext?

[Vinext](https://vinext.io/) is Cloudflare's experimental implementation of the public Next.js API surface on top of Vite. The goal is to let a Next.js app keep familiar App Router patterns, React Server Components, route handlers, and `next/*` imports while using Vite as the build and dev toolchain instead of the standard Next.js compiler pipeline.

For this template, Vinext is the runtime and deployment path for Cloudflare Workers. `pnpm dev` starts the Vinext development server, `pnpm build` produces the Vinext/Vite production output, and `pnpm deploy` uses `vinext-cloudflare deploy` to build and deploy the Worker. Vinext has first-class Cloudflare Workers support, including access to bindings such as D1, KV, R2, Images, Durable Objects, and AI through `cloudflare:workers`.

Vinext is not a fork of Next.js and is not affiliated with Vercel. It is still experimental, so framework-sensitive changes should be verified with `pnpm run check:vinext`, `pnpm run typecheck`, `pnpm run lint`, and `pnpm run build`.

> [!TIP]
> This template is brought to you by 👉 [Aski.Chat](https://aski.chat?utm_source=saas-template-readme) 👈 - AI customer support agents that answer visitors, capture leads, and surface customer intelligence from every conversation.
>
> - Website-trained AI agents for support and sales
> - Lead capture and qualification from real conversations
> - Learn what customers keep asking, then improve your docs, FAQs, and product
>
> Turn every visitor question into a faster answer and a sharper product signal.

# Features

- **Authentication.** Session auth modeled on Lucia (no Lucia package), with sessions in Cloudflare KV.
  - Email and password sign-up and sign-in, email verification, forgot and change password.
  - Passkeys (WebAuthn) and Google sign-in.
  - Turnstile captcha and KV rate limits on the auth endpoints.
  - A session list where users sign out other devices.
- **Teams (multi-tenancy).** Teams, invitations, roles, and permissions.
- **Billing.** One Stripe subscription per team (Free / Pro / Enterprise), with plans defined in code.
  - Embedded Stripe Payment Element, in-app plan changes and cancellation, and the Stripe Customer Portal.
  - Webhooks drive the subscription state. Plan limits (for example seats) gate features.
  - Optional yearly prices and staff limit overrides. `pnpm stripe:setup` creates the Stripe resources.
- **Public API, OAuth, and MCP.**
  - A versioned REST API at `/api/v1` (Hono) that calls the same service layer as the app.
  - An OpenAPI 3.1 document from the Valibot schemas, and a server-rendered reference at `/docs/api`.
  - API keys for users and teams, with scopes and optional expiry.
  - An OAuth 2.1 authorization server and a remote MCP server whose tools come from the OpenAPI document.
- **Admin dashboard.** Users, teams, account bans, the registration blocklist, OAuth apps, scheduled jobs, and cache tools.
- **CMS.** Blog and docs collections with a TipTap editor, a docs navigation builder, an R2 media library, tags, drafts and scheduled posts, version history, and full-text docs search.
  - Sitemap, JSON-LD, generated OpenGraph images, `llms.txt`, and Markdown views of public pages (`.md` suffix or `Accept: text/markdown`).
- **Email.** Transactional emails through Cloudflare Email Service, with a local preview (`pnpm email:preview`).
- **Internationalization.** Localized URLs and JSON message catalogs (English and Spanish). See [docs/i18n-and-locale-routing.md](docs/i18n-and-locale-routing.md).
- **Forms.** Valibot schemas shared by React Hook Form on the client and server actions on the server.
- **UI.** Tailwind CSS, Shadcn UI and Base UI, light and dark mode.
- **Data.** Drizzle ORM on Cloudflare D1, with generated migrations and a local SQLite database.
- **Tests and CI.** Vitest unit tests, Workers integration tests, and Playwright E2E tests. GitHub Actions run the checks, apply migrations, deploy, and track the deploy size.

## Internationalization (i18n)

[use-intl](https://www.npmjs.com/package/use-intl) supplies the translator and the React hooks. The locale routing and the server API live in `src/i18n/`. For the rules, see [docs/i18n-and-locale-routing.md](docs/i18n-and-locale-routing.md).

To add a locale (for example French):

1. Add `"fr"` to `LOCALES` and a `fr` entry to `LOCALE_LABELS` and `LOCALE_OG_MAP` in `src/i18n/config.ts`.
2. Add an `fr` loader to `CATALOG_LOADERS` in `src/i18n/message-catalogs.ts`.
3. Create `src/i18n/messages/fr.json` with every key in `en.json`. The app does not fill missing keys from the default catalog.

`messages/en.json` defines the type-safe keys, through `src/i18n/use-intl.d.ts`.

# Running it locally

1. `pnpm install`
2. `pnpx wrangler login` - Login to your Cloudflare account to use Cloudflare bindings while testing locally.
3. Copy `.env.example` to `.env` and fill in the values.
4. `pnpm db:migrate:dev` - Creates a local SQLite database and applies migrations
5. `pnpm db:seed` - Seeds the database with test data
6. `pnpm dev` - Starts the Vinext development server
7. Go to http://localhost:3000/sign-in and login with the test user credentials: test@test.com / password
8. Go to http://localhost:3000/admin to manage users and the CMS.

## Billing setup (team subscriptions)

Billing is per-team: each team owns a single Stripe subscription to a plan (Free / Pro / Enterprise). Plans are defined in [`src/constants/plans.json`](src/constants/plans.json). The app and the setup script both read this file. Payment collection uses embedded Stripe Elements (the Payment Element), and plan changes/cancellation are handled by in-app server actions. The hosted [Stripe Customer Portal](https://docs.stripe.com/customer-management) handles payment methods, invoice history, and billing details. The billing page shows a "Manage billing" button after the team has a Stripe customer.

The subscription lifecycle is **webhook-driven**: Stripe is the source of truth and the DB is a cache updated from webhook events. The app never mutates subscription state from the client's `confirmPayment` result alone.

Billing is enabled only when `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` are all set (see `isBillingEnabled()` in [`src/flags.ts`](src/flags.ts)); otherwise the billing UI is hidden and the webhook route no-ops.

Happy path:

1. Create a Stripe account and copy `sk_test_...` / `pk_test_...` into `.env` (`STRIPE_SECRET_KEY`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`).
2. Run `pnpm stripe:setup` — this idempotently creates the products + recurring prices for the paid plans and, by default, upserts the resolved `STRIPE_PRICE_PRO` / `STRIPE_PRICE_ENTERPRISE` values into `.env` (replacing existing keys in place, never duplicating). When yearly billing is enabled (see below) it also creates the yearly prices and writes `STRIPE_PRICE_PRO_YEAR` / `STRIPE_PRICE_ENTERPRISE_YEAR`. It refuses to run against a live key unless you pass `--live`. Use `--dry-run` to preview without changing anything, or `--no-write` to create the Stripe resources but only print the values instead of touching `.env`.
3. Local webhooks: run the command below. It uses `STRIPE_SECRET_KEY` from `.env`, so you do not need `stripe login`. Before it listens, it writes the CLI's signing secret to `.env` as `STRIPE_WEBHOOK_SECRET` when the value is different. After it writes a new value, restart the dev server. It forwards all events, and the webhook ignores the events it does not handle. For `pnpm preview`, run `STRIPE_LISTEN_PORT=8787 pnpm stripe:listen`.

   ```bash
   pnpm stripe:listen
   ```
4. Production: `pnpm stripe:setup --with-webhook https://<domain>/api/stripe/webhook`, then set the secrets via `wrangler secret put STRIPE_SECRET_KEY` and `wrangler secret put STRIPE_WEBHOOK_SECRET`.
5. Manual Dashboard alternative: create the Products + recurring Prices yourself, add a webhook endpoint for the subscription/invoice events to `/api/stripe/webhook`, and copy the price IDs + signing secret into your env.
6. Customer Portal: `pnpm stripe:setup` also provisions a portal configuration (written to `.env` as `STRIPE_PORTAL_CONFIG_ID`) that enables payment method updates, invoice history, and billing-details editing — including business name, address, and VAT/tax IDs, which Stripe prints on invoices automatically. The portal configuration turns off plan changes and cancellation, because in-app server actions handle them. Two paths could leave conflicting subscription state. If `STRIPE_PORTAL_CONFIG_ID` is unset, sessions fall back to the account's default portal configuration ([Settings → Billing → Customer portal](https://dashboard.stripe.com/settings/billing/portal)).

The billing page lives at `/dashboard/teams/[teamSlug]/billing` (the generic `/dashboard/billing` nav item redirects there for the selected team).

**Yearly billing:** set `yearlyDiscountPercent` in [`src/constants/plans.json`](src/constants/plans.json) (e.g. `20`) to offer every monthly paid plan as a yearly subscription at that percentage off — the yearly amount is derived as `monthly × 12 × (100 − discount) / 100`, the billing page gains a Monthly/Yearly toggle with a "Save X%" badge, and existing subscribers can switch interval in place (prorated by Stripe). Re-run `pnpm stripe:setup` after changing it so the yearly prices exist. Remove the key to keep billing monthly-only.

**Entitlements & downgrades:** feature access is derived from the team's plan via `getTeamEntitlements` ([`src/utils/entitlements.ts`](src/utils/entitlements.ts)). Plan limits (e.g. seats) are enforced only at *grow* points such as inviting members — a team that drops to a lower plan keeps its existing members and is never auto-evicted.

**Payment emails:** when a subscription becomes `past_due` or `unpaid`, every team owner gets one email (`Emails.PaymentPastDue`, `Emails.PaymentUnpaid`). The unpaid copy says the team and its data stay. If your fork deletes data when a team moves to Free, change that copy in every locale catalog.

**Staff limit overrides:** staff can replace a plan limit for one team, on the admin team page or through `/api/admin/v1`. For the rules, see `getTeamEntitlements` in [`src/utils/entitlements.ts`](src/utils/entitlements.ts) and the bounds in [`src/constants/limit-overrides.ts`](src/constants/limit-overrides.ts).

## AI-agent platform (public API, OAuth, MCP)

The template ships a public machine surface next to the web app: a versioned REST API, an OpenAPI document, an OAuth 2.1 authorization server, and a remote MCP server. You describe an endpoint once. It then appears in the reference, in `openapi.json`, and as an agent tool.

**Public REST API.** A [Hono](https://hono.dev/) app mounted at `/api/v1` ([`src/api/`](src/api)). Handlers call the same `src/lib/**` service functions as the app's server actions. Requests are authenticated by a bearer credential, rate limited per credential by the app's shared KV limiter (`RATE_LIMITS.API_AUTHED` / `RATE_LIMITS.API_ANON` in [`src/utils/with-rate-limit.ts`](src/utils/with-rate-limit.ts)), and failures come back as [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem documents whose `code` member is a stable, untranslated identifier.

**OpenAPI + docs.** `GET /api/v1/openapi.json` is generated from the Valibot request/response schemas in [`src/schemas/api/`](src/schemas/api) and the `describeRoute` metadata on each route. The server renders the reference at `/docs/api` from that document. Its only client JavaScript is a filter over the endpoints. `/docs/authentication`, `/docs/api/errors`, and `/docs/mcp` cover credentials, error codes, and agent setup. Add `.md` to a public page URL to get Markdown, or send `Accept: text/markdown` to the page URL and the Worker redirects there. `/llms.txt` points agents at the spec, MCP endpoint, and docs tree. To extend the API and MCP in a fork, see [`docs/extending-api-and-mcp.md`](docs/extending-api-and-mcp.md).

**API keys.** Users create keys under **Settings → API & MCP**, teams under team settings (gated by the `MANAGE_API_KEYS` team permission). A key carries scopes and an optional expiry, its secret is displayed once, and only a hash plus the last characters are stored. Keys are cached in KV for a few minutes with the same version/TTL discipline as sessions, so revocation is immediate locally and propagates in about a minute. The prefixes live at the top of [`src/constants.ts`](src/constants.ts) — **rebrand them when forking**, because secret scanners attribute a leaked key to whoever owns the prefix.

**OAuth 2.1 provider.** [`@cloudflare/workers-oauth-provider`](https://github.com/cloudflare/workers-oauth-provider) wraps the Worker in `worker-entrypoint.ts`. It serves the discovery documents, the token endpoint, Client ID Metadata Document identity, and (when `OAUTH_OPEN_DCR_ENABLED` is on) dynamic client registration; the consent screen at `/oauth/authorize` is our own page. Stable CIMD or operator-issued client identities are preferred for trusted integrations. DCR remains the compatibility fallback: every generated client ID is kept distinct, shown as unverified, and clamped to `DCR_ALLOWED_SCOPES` until an admin verifies that exact registration at `/admin/oauth-apps`. Users see and revoke every connected app under **Settings → API & MCP**, alongside the agent-connection guide and their API keys.

**MCP server.** `/mcp` speaks Streamable HTTP and accepts both credential types. Tools are derived from the OpenAPI document at request time ([`src/mcp/derive-tools.ts`](src/mcp/derive-tools.ts)) and filtered by the caller's scopes. `tools/list` shows only the tools the credential can call. Tool calls run in-process in the Hono app, with no self-fetch.

**Connecting an agent.** Hosted assistants (claude.ai, ChatGPT) connect over OAuth: paste the MCP URL and approve the consent screen. CLI and editor clients (Claude Code, Codex, Cursor, VS Code, Antigravity, Grok CLI) can do that too, or send an API key as an `Authorization: Bearer` header. Ready-made snippets for each client are rendered from [`src/constants/agent-clients.ts`](src/constants/agent-clients.ts) on the API-keys settings page and at `/docs/mcp`.

**Extending it in your fork:**

| File | What to change there |
| --- | --- |
| [`src/api/index.ts`](src/api/index.ts) | `registerCustomRoutes` — mount your routers; they inherit auth, rate limiting, and problem+json errors |
| [`src/schemas/api/`](src/schemas/api) | Valibot request/response schemas (these also type the derived agent tools) |
| [`src/lib/api/scopes.ts`](src/lib/api/scopes.ts) | The scope catalog and the ceiling for self-registered OAuth clients |
| [`src/mcp/tool-overrides.ts`](src/mcp/tool-overrides.ts) | Rename, re-describe, or hide a derived tool by `operationId` |
| [`src/mcp/index.ts`](src/mcp/index.ts) | `registerCustomTools` — agent tools with no REST equivalent |
| [`src/constants/agent-clients.ts`](src/constants/agent-clients.ts) | The agent-client registry behind every setup snippet |

No extra secrets are needed: the provider generates and stores its own key material. The Cloudflare-side additions are covered under [Changes to wrangler.jsonc](#changes-to-wranglerjsonc).

## End-to-end tests

E2E tests use Vitest with Playwright-driven Chromium pages and run against the production-style local Worker preview.

After cloning the project, install the Playwright Chromium browser once on your machine:

```bash
pnpm exec playwright install chromium
```

This browser binary is not downloaded automatically by `pnpm install`. It is kept outside the repo in Playwright's local browser cache, so you normally only need to run the install command after a fresh machine setup, a new Playwright version, or a cleared Playwright cache.

Run the E2E suite with:

```bash
pnpm run test:e2e
```

The E2E runner stores its temporary files under `tmp/e2e`, creates a fresh local Wrangler/D1 state under `tmp/e2e/wrangler-state`, applies all D1 migrations, runs `src/db/seed.sql`, builds the app, starts Wrangler preview on that isolated state, then runs the browser tests against the preview Worker. If the existing `dist` output matches the current build input fingerprint, the runner reuses that fresh Vinext build instead of rebuilding. The build and D1 setup run in parallel, and Vitest runs test files in parallel with isolated Playwright browser contexts. This keeps E2E data separate from your normal local `.wrangler` development state.

VS Code Vitest Explorer is configured through `.vscode/settings.json` to use `vitest.e2e.config.ts`. Running an individual E2E test from the editor uses Vitest global setup to create the same isolated Wrangler/D1 state and preview Worker before the selected test starts.

In CI, install Chromium before running the suite:

```bash
pnpm exec playwright install --with-deps chromium
pnpm run test:e2e
```

## Useful commands

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Start the Vinext development server. It also runs the Cron Triggers of `wrangler.jsonc` on their schedule |
| `pnpm build` | Build the app with Vinext and Vite |
| `pnpm start` | Start the local Vinext production server |
| `pnpm preview` | Build, then preview the Worker locally with Wrangler. It also runs the Cron Triggers on their schedule |
| `pnpm run test:unit` | Run co-located Vitest unit tests |
| `pnpm run test:integration` | Run Cloudflare Workers Vitest integration tests with local D1/KV/Queue bindings |
| `pnpm run test:e2e` | Run Playwright-driven E2E tests against a clean local Wrangler/D1 preview |
| `pnpm deploy` | Build and deploy with `vinext-cloudflare deploy` |
| `pnpm deploy:dryrun` | Build and run a Wrangler deploy dry run into `worker-dist` |
| `pnpm check:vinext` | Run the Vinext compatibility checker |
| `pnpm run lint` | Run Oxlint |
| `pnpm run typecheck` | Run TypeScript without emitting files |
| `pnpm run cf-typegen` | Regenerate Cloudflare Worker types |

## Local mode on a non-local URL

The app runs in local mode when `NEXT_PUBLIC_SITE_URL` is a local origin. In local mode, the app logs transactional emails instead of sending them, skips rate limits, and skips CMS page warm-up.

To keep local mode on another URL, such as a VPS on a private network, set `NEXT_PUBLIC_APP_LOCAL_MODE=true` at build time:

```bash
NEXT_PUBLIC_SITE_URL=https://dev-box.example.ts.net:3000 NEXT_PUBLIC_APP_LOCAL_MODE=true pnpm build
pnpm exec wrangler dev --ip 127.0.0.1 --port 3000
```

`pnpm deploy` stops when this variable has a value other than `false`.

## Changes to wrangler.jsonc

After making a change to `wrangler.jsonc`, run `pnpm run cf-typegen` to regenerate `worker-configuration.d.ts`.

Cloudflare bindings are defined in `wrangler.jsonc` and exposed to server code through `cloudflare:workers` or the local helper in `src/utils/cloudflare-context.ts`. The custom Worker entry lives in `worker-entrypoint.ts` and is configured as the `main` entry in `wrangler.jsonc`.

Bindings worth knowing about when you fork:

- `D1_DB`, `KV_STORE`, and `R2_BUCKET` — the app database, the shared KV namespace, and the media bucket. They were named `NEXT_TAG_CACHE_D1`, `NEXT_INC_CACHE_KV`, and `NEXT_INC_CACHE_R2_BUCKET` before; rename them in your own `wrangler.jsonc` when you merge this change. The resource ids do not change, so no data moves.
- `OAUTH_KV` — a **second binding onto the same KV namespace** as `KV_STORE`, not a new namespace. `@cloudflare/workers-oauth-provider` hardcodes the binding name, and its keys are prefix-scoped (see `OAUTH_RESERVED_KV_PREFIXES` in `src/constants.ts`), so nothing collides with the app's own keys. Point it at your own namespace id together with `KV_STORE`.
- The `global_fetch_strictly_public` compatibility flag is required by the OAuth provider's client-metadata fetches; leave it in place.

## Things to change and customize before deploying to production

1. Go to `src/constants.ts` and update it with your project details — including `API_KEY_PREFIX_LIVE` / `API_KEY_PREFIX_TEST`, so leaked keys are attributed to you and not to the template
2. Update the `name` field in `package.json` to your project name so generated metrics and package metadata identify the reused template correctly
3. Update `AGENTS.md` with your project specification so that AI coding agents can give you better suggestions
4. Update the footer in `src/components/footer.tsx` with your project details and links
5. **Replace the logo** — the template ships a placeholder mark (three cascading planes in the marketing amber). It appears in the header, the footer lockup, every generated OpenGraph card, and the favicon. `src/constants/logo.ts` is the only source: swap the two gradient stops to rebrand it in place, or edit `LOGO_PLANE_PATHS` to replace the artwork. Then run `pnpm logo:generate` to rewrite the three static copies, `src/app/icon.svg`, `src/app/favicon.ico`, and `public/logo.svg`. `pnpm run test:unit` fails while a copy is stale
6. **Update the OpenGraph card colors** in the `COLORS` map at the top of `src/lib/og/og-image.tsx`. These are literal hex mirrors of the dark-theme tokens in `globals.css`, duplicated because satori resolves neither CSS variables nor `oklch()` — so restyling the app does **not** restyle the social cards, and they will keep shipping the template's amber until you change them here too
7. Optional: Update the color palette in `src/app/globals.css`
8. Update the metadata in `src/utils/root-metadata.ts` (`authors`, `creator`, the Twitter handle) with your project details — the root layout, `src/app/[locale]/layout.tsx`, reads it
9. Update `cms.config.ts` if necessary
10. **Replace the legal pages.** The Terms of Service and the Privacy Policy (`Legal.Terms` and `Legal.Privacy` in every catalog under `src/i18n/messages/`) are placeholder text, not a legal agreement. Write your own text, then remove the placeholder notice from `src/app/[locale]/(legal)/layout.tsx`

## Production deployment

The source of truth for preparing and deploying this template to production is the repo-local AI agent skill at `.agents/skills/prepare-cloudflare-production-deployment/SKILL.md`.

That skill covers Cloudflare resource provisioning with [Cloudflare MCP](https://developers.cloudflare.com/agents/model-context-protocol/mcp-servers-for-cloudflare/), GitHub Actions secrets and variables with the [GitHub CLI](https://cli.github.com/), `wrangler.jsonc` binding updates, Worker secrets, Turnstile, Email Sending, and deployment verification.

### Preflight for the `team_security_hardening` migration (existing databases only)

This migration promotes previously non-unique indexes to unique ones. On a database with existing team data, run these read-only checks first — any returned rows must be deduplicated manually (keep the active/oldest row, repoint references) before applying the migration, or `CREATE UNIQUE INDEX` will fail mid-deploy:

```sql
-- Duplicate team memberships (same team + user more than once)
SELECT teamId, userId, COUNT(*) AS n FROM team_membership GROUP BY teamId, userId HAVING n > 1;

-- Duplicate role names within a team
SELECT teamId, name, COUNT(*) AS n FROM team_role GROUP BY teamId, name HAVING n > 1;
```

Run them with `wrangler d1 execute <DB_NAME> --remote --command "<query>"`.

The migration also deletes all pending (unaccepted) team invitations: invitation tokens are now stored hashed, so pre-existing plaintext-token invite links can no longer be redeemed. After deploying, ask team owners to resend any outstanding invitations.
