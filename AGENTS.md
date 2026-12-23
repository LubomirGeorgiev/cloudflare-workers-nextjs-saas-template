# Cloudflare Workers SaaS Template

Next.js App Router and RSC on Vinext (Vite), Cloudflare Workers with D1, KV, R2, and Queues, Drizzle, Valibot, Tailwind, Base UI. Forks merge this template, so keep it easy to merge.

Lint, types, and tests hold the code rules. When one fails, its message gives the reason and the fix. Do not suppress or cast around it. The comments in the code give the reason for each odd value.

## Checks

- Run `pnpm check` after each change.
- Run `pnpm test:integration` for SQL, KV, queues, webhooks, the REST API, or MCP.
- Run `pnpm check:vinext` and `pnpm build` for routes, server actions, bindings, or build config.
- Run `pnpm test:e2e` for user journeys or cache headers. It builds the app itself.
- After `pnpm db:generate`, read the SQL. A table rebuild means drift: fix the source, and do not edit the SQL.
- Sign in locally with `test@test.com` / `password`.

## Judgment that no check covers

- Do what the task asks, at that scope. Name a better way in one sentence.
- Search for a helper, constant, or schema before you write one. One business rule has one home. A preview and its mutation call the same function.
- Put the decision in a pure function and the I/O in a thin caller.
- Order writes so that a failure leaves a safe state. Give each effect after the commit its own `.catch`.
- When you add a cap, also handle the rows that already exceed it.
- Put customer copy, emails included, in every locale catalog. The admin area is English only on purpose.
- Write tests that pass in a fork with other names, domains, and flags. Read expected values from constants.

Before you change what a public page shows, how it is cached, or a cache header, read [docs/edge-caching.md](docs/edge-caching.md).

## Safety

- GitHub Actions deploys. Never run `pnpm deploy`.
- Production is read-only. Before any write, delete, purge, migration, or secret change, get approval in the current message.
- Never print secrets, tokens, or personal data. Never touch KV keys under `OAUTH_RESERVED_KV_PREFIXES`.
