# API, OAuth, and MCP internals

Where each part of the public surface lives, and why. The rules for agents are in `AGENTS.md`. To
add a surface in a fork, see [`extending-api-and-mcp.md`](extending-api-and-mcp.md).

You declare an endpoint once. It becomes an operation in the OpenAPI document, an entry in the
reference at `/docs/api`, and an MCP tool. The parts:

- The Hono app in `src/api/`, at `/api/v1`.
- The document at `/api/v1/openapi.json`.
- The OAuth 2.1 provider, which wraps the Worker in `worker-entrypoint.ts`.
- The MCP server at `/mcp`.

## Where things live

| Concern | Home |
| --- | --- |
| Route declaration: scope, audience, and document metadata in one call | `src/api/operation.ts` |
| Scope catalog | `src/lib/api/scopes.ts` |
| Audience vocabulary and the `x-audience` extension | `src/lib/api/audience.ts` |
| `x-mcp` extension and `hiddenFromMcp()` | `src/lib/api/openapi-extensions.ts` |
| Principal and its AsyncLocalStorage | `src/lib/api/principal.ts` |
| RFC 9457 problem+json mapper | `src/lib/api/errors.ts` |
| Field-error vocabulary and Valibot-issue mapping | `src/lib/api/field-errors.ts` |
| Agent-readable prose for keyed `ActionError`s | `src/lib/api/error-details.ts` |
| Request and response schemas | `src/schemas/api/` |
| Generated OpenAPI document | `src/api/generated-document.ts` |
| RFC 9727 API catalog | `src/lib/api/api-catalog.ts` |
| Document generation | `scripts/generate-openapi.mjs` via the vite plugin `tools/openapi-document.ts` |
| Neutral document walking | `src/lib/api/openapi-walk.ts` |
| Docs view model | `src/lib/api/reference-model.ts` |
| MCP tool derivation and curation | `src/mcp/derive-tools.ts`, `src/mcp/tool-overrides.ts` |
| Agent-client registry | `src/constants/agent-clients.ts` |
| Endpoint paths and flags | `src/constants.ts` |
| Internal scope catalog (`server-only`) | `src/lib/api/admin-scopes.ts` |
| Internal route declaration and guard | `src/api/admin/operation.ts`, `src/lib/admin/admin-principal.ts` |
| Internal Hono app and its routes | `src/api/admin/index.ts`, `src/api/admin/routes/` |
| Internal document, and the producer for its one route | `src/api/admin/generated-document.ts` |
| Internal document route (admin cookie session or admin bearer) | `src/api/admin/openapi-endpoint.ts` |
| Internal MCP server | `src/mcp/admin.ts` |
| Internal key minting | `src/lib/admin/admin-api-keys.ts` |
| Server-side OAuth lifecycle tuning | `src/constants/oauth.ts` |
| Both KV key-space registries | `src/constants/kv-prefixes.ts` |
| Rate-limit header formatting | `src/lib/api/rate-limit-headers.ts` |

The build creates the document once. The `openapi.json` route, the docs page, and MCP share it.
They read it through `openapi-walk.ts`, so the docs and MCP do not import each other. For the same
reason, `reference-model.ts` gets its operationId → tool-name map from its caller.

## Discovery: `/.well-known/api-catalog`

RFC 9727. One RFC 9264 linkset, with one context for each published API (`/api/v1` and `/mcp`).
Each context names:

- the OpenAPI document (`service-desc`),
- the human docs (`service-doc`: the page and its `.md` twin, each with its media type),
- the RFC 9728 protected resource metadata (`service-meta`).

An agent that knows only the origin reads this first. So it answers before any credential check,
from the same edge fast path as `openapi.json` in `worker-entrypoint.ts`, on `GET` and `HEAD` only.

`src/lib/api/api-catalog.ts` builds it from constants and serializes it once per isolate. Its
titles are not translated: it is a machine response, and the edge has no request scope to read a
locale from. Every HTML response links it with a `rel="api-catalog"` `Link` header, and `RootShell`
renders the same relation as a `<link>`, the same as for llms.txt.

## Scope and audience: where the check goes

The checks run at three layers. This is defense in depth at a public credential boundary. Put a
new check at the layer that owns the rule. The checks only narrow a caller's permissions. They
never grant one. A cookie session has no principal in scope, so these checks do not affect it.

1. **Transport** (`apiOperation` → `policyGuard`). It declares the operation's scope and audience
   for the document, and refuses before any validator runs. A credential that cannot call an
   operation must not learn its request schema from a 400.
2. **Team services** (`requireTeamPermission` → `assertTeamAudience`). Every team-scoped service
   checks the audience again. A route that forgets to declare one still cannot act on another team.
3. **Account-only services** (`createApiKey` → `assertAccountAudience`). Services that create
   credentials or do other high-risk account work check the account audience themselves.

`audience` is `"account"`, `"team"` (the route has a `teamId` path parameter), or `"any"`. The API
refuses a team API key (`teamId` set) outside its team. A route that declares no policy fails the
route-table audit in `tests/integration/api-route-policy.test.ts`. `policyGuard` checks the audience
before the scope. A team key cannot hold an account-only scope, so a scope refusal first would tell
an agent to get a grant that it can never get.

### The unscoped operation

`GET /api/v1/credential` (`getCredential`) is the only operation with `scope: null`. It reports the
calling credential: kind, audience, team, and the scopes **in force**. A caller that a guard refused
can use it to learn what it holds. A scope on this route would block that caller.

It reports the credential, not the account. `/me` reports the owner and stays account-only, so a
team key cannot reach it. This is why the route can be unscoped without showing a team key more.

- `team` comes from the principal's audience. So the route needs no D1 read, and it still names
  the team after the owner lost the membership (which makes the key inert).
- It reports only the team id. `getTeam` and `listTeams` require `teams:read` for the name and the
  slug, and this route has no scope.
- `team: null` means only one thing: the credential is personal.

`scope` on `ApiOperationPolicy` is `ApiScope | null` and stays required. So a missing scope is a
compile error, and you must write `null` explicitly. These checks keep `null` safe:

- `securityForScope()` still emits both security schemes. An empty scope list requires a
  credential. No security at all would make the route public.
- `policyGuard` falls back to `requirePrincipal()`.
- The route-table audit in `tests/integration/api-route-policy.test.ts` fails unless the only
  null-scope operation is `getCredential`, a GET with `audience: "any"`.
- `tests/integration/api-openapi-spec.test.ts` fails on any unscoped operation that is not a GET.

### Scopes a team key may not hold

If every operation of a scope declares `audience: "account"`, the scope is useless on a team key:
the audience check refuses it. So `API_SCOPES` marks such entries `accountOnly`.
`scopesForAudience` holds the rule, and four places use it:

- `createApiKey` and `updateApiKeyScopes` refuse the combination. The check is in the service and
  not in `createApiKeySchema`: a Valibot `check` gives a machine caller only `invalid_value` on
  `/scopes`. The service names the scopes and the fix through `src/lib/api/error-details.ts`.
- `ScopePicker` shows a team key only the scopes that `scopesForAudience` allows.
- `toPrincipal` in `src/utils/kv-api-key.ts` removes them, so an older key works without a
  migration.
- `toSummary` in `src/lib/api-keys/api-keys.ts` removes them on every read, so the settings page and
  `GET /api-keys` show the grant that the resolver enforces.

The flag copies what the route table says. It lives in the catalog, so key creation does not import
the OpenAPI document into a page bundle. Two tests in `tests/integration/api-route-policy.test.ts`
check every flag against the mounted routes. If you mount a team route under an account-only scope,
CI fails until you change the flag.

## The internal admin surface

A second REST API at `/api/admin/v1` and a second MCP server at `/mcp/admin`, for staff tools.
They are not in the published OpenAPI document, the RFC 9727 catalog, `llms.txt`, the sitemap, or a
`WWW-Authenticate` challenge. Staff read their docs at `/admin/api`.

**The internal scopes are a separate catalog.** `ADMIN_SCOPES` is in `src/lib/api/admin-scopes.ts`,
not in `API_SCOPES`. Every surface that publishes a scope reads `API_SCOPE_NAMES`: OAuth
`scopesSupported`, RFC 9728 resource metadata, the DCR allowlist, the consent clamp, the settings
scope picker, the API key request schema, and the scope map of the OpenAPI security scheme. So
these files need no filter to hide an internal scope.

That module is `server-only`. Client components import `scopes.ts`, so everything in it ships in
public JavaScript. An import of the internal catalog from a client component is a build error.

**Two documents, one generator run.** `scripts/generate-openapi.mjs` prints
`{"public": ..., "admin": ...}`, and the vite plugin splits it into `virtual:api-openapi-document`
and `virtual:admin-openapi-document`. Before it prints, the generator checks that the public half has no admin scope name and no admin
path. This is the only place where both documents are in one process. Only `src/mcp/admin.ts`, the
`/admin/api` page, and `ADMIN_API_OPENAPI_PATH` read the internal document.

**The internal document over HTTP.** `ADMIN_API_OPENAPI_PATH` (`/api/admin/v1/openapi.json`) is the only internal path that a browser
can read. `src/api/admin/openapi-endpoint.ts` accepts two credential kinds, which arrive by
different routes:

- **Cookie.** The OAuth provider refuses a request with no bearer token before any handler runs.
  `handleApiRefusal` in `worker-entrypoint.ts` catches that refusal. It resolves the session from
  the raw `Cookie` header with `getSessionFromRequestCookies` and reads the role from D1 with
  `isLiveAdmin`. This needs the provider to answer a request with no credential with exactly 401.
  If a library upgrade returns 403, this path stops working. The integration test sends a real
  cookie request to catch that.
- **Bearer.** The provider validates an admin API key or an OAuth grant onto `ctx.props`, as for
  every other internal request. `adminApiHandler` answers before it builds the Hono app.
  `assertAnyAdminPrincipal` checks it. Any internal scope can read the document, not only
  `admin:read`, because an admin can create a write-only key, and that key needs the reference.

The document path handles its own refusal on every method. The provider adds a `WWW-Authenticate`
challenge to each `apiHandlers` 401, which would reveal the path. `handleApiRefusal` matches the
path only and replaces that 401 with the problem+json that a `GET` with no credential gets.

The route is not a Hono route on `adminApiApp`. So `tests/integration/admin-api-route-policy.test.ts`
can still check that every mounted internal route uses `adminOperation`. Like `/mcp/admin`, the
endpoint is not advertised:

- Every refusal is problem+json, with no `WWW-Authenticate` challenge and no endpoint name.
- The response is `Cache-Control: no-store`.
- No published document has the path.

`tests/integration/admin-openapi-endpoint.test.ts` checks all of this.

**Authorization needs two facts.** `assertAdminPrincipal` requires the operation's `admin:*`
scope, and it reads the account's role from D1 on every request. `assertAnyAdminPrincipal` is the
same check for the two entry points that accept any internal scope: the MCP session and the document
route. Both use one role check.

- It reads the principal passed to it, not ambient state. The internal MCP server checks once while
  it builds a session, before any dispatch enters `runWithPrincipal`.
- It does not use `principal.user.role`, which comes from a KV snapshot with a TTL. The D1 read
  makes a demotion take effect at once.
- A caller who is not a live admin gets the same refusal with or without the scope. So a non-admin
  cannot learn that a second scope catalog exists.

**The owner's key lists do not show internal keys.** `listUserApiKeys` returns
`PublicApiKeySummary[]` and removes any key with a scope outside the public catalog. This covers
account settings and `GET /api/v1/api-keys`. Keep this filter: a third-party OAuth client can hold
`api-keys:read`, and the list would show it the internal scope names. Staff manage internal keys at
`/admin/api`.

**A demotion revokes them.** `setUserRole` in `src/lib/admin/users.ts` is the only code that
writes `user.role`. When it writes a non-admin role, it revokes the user's internal keys and every
OAuth grant with an internal scope. Then the session refresh purges their bearer snapshots.

- The key sweep splits its id list under the D1 parameter limit. The grant sweep runs in small
  batches. Each cleanup has its own `.catch`, so a failure in one store does not skip the other or
  the session refresh.
- The role check already makes those keys powerless. But each key is still a live secret that its
  owner cannot see: the owner's lists hide internal keys, and `/admin/api` needs the admin role.
- The grant revoke also removes `admin:*` from the connected apps in the user's settings. A later
  promotion does not restore the grant without new consent.
- The cleanup deletes the key rows (`deleteApiKeysByIds`). No row stays as history.
- The cleanup runs whenever the new role is not admin. So it also fixes a key that survived a
  demotion made directly in the database.

**A credential gets an `admin:*` scope in two ways:**

- An API key from `createAdminApiKey`, which a signed-in admin creates in the admin panel.
- An OAuth grant, so agent clients can sign in normally.

An OAuth grant creates no `api_key` row. The consent step in `src/lib/oauth/consent.ts` drops an
`admin:*` scope unless the user is an admin and the app is verified.

`createApiKey` and `createAdminApiKey` both call `issueApiKey`, which does not know the catalogs.
Each caller passes its own scope check and key prefix. `createApiKey` passes `isApiScope`, so the
settings action, the public REST route, and MCP refuse an internal scope as an unknown name.
`createAdminApiKey` passes `isAdminScope` after it checks the admin role. No REST or MCP operation creates these keys.
Otherwise an admin credential could extend its own life without a person at a browser.

**The ingest scope is for machine keys only.** `admin:alerts:ingest` lets a machine send alerts
and heartbeat pings over REST. The rules are in `src/lib/api/admin-scopes.ts`:

- `mixesIngestScope` holds the rule that the ingest scope is the only scope of its key. It uses
  `mixesExclusiveScope` in `src/lib/api/scopes.ts`, which the key dialog also uses.
  `createAdminApiKey` refuses a mix, so a leaked machine key can read nothing.
- `ADMIN_OPERATOR_SCOPE_NAMES` is every internal scope except the ingest scope. OAuth consent, the
  internal discovery document, the bearer challenge, and `assertAnyAdminPrincipal` use it. So an
  ingest key cannot open the admin MCP session or read the internal document.
- The admin MCP server hides each tool with the ingest scope.

`clampAdminScopesForConsent` handles OAuth. It requires a live admin as the consenting user and a
verified client. The public catalog applies the same verification rule to `api-keys:*` against
phishing, and these scopes reach every account. An admin can verify the client on the consent screen
(`verifyConsentClientAction`), with one click.

Discovery is also separate. The internal endpoints publish their own RFC 9728 document and bearer
challenge from `worker-entrypoint.ts`, with `ADMIN_SCOPE_NAMES`. The provider's challenge names the
public catalog, and a client would ask for a token that these endpoints refuse.
`tests/integration/admin-surface-discovery.test.ts` pins both directions.

`tests/integration/admin-api-route-policy.test.ts` audits the internal route table and pins the two
tables apart; `src/lib/api/admin-scopes.test.ts` pins the catalog separation at every grant point.

## Errors

Do not translate machine responses. Throw `ActionError` with a stable code. The problem mapper
emits `code` and an untranslated `detail`. A new code needs a row on `/docs/api/errors` in every
locale catalog.

A validation failure has an `errors` array. Each entry is `{ in, pointer, code, params? }`: the
OpenAPI parameter location, an RFC 6901 JSON Pointer, and a code from `FIELD_ERROR_CODES`. The code
comes from the shape of the Valibot issue, not from a `Validation.*` catalog key. So you can change
message copy, and a schema needs no per-field setup. Both code lists publish as enums in the
document and as tables on `/docs/api/errors`. A new code needs a catalog row in every locale.

An agent gets prose for a keyed `ActionError` only if the key has an entry in
`src/lib/api/error-details.ts`. Without one, it gets the generic sentence for the status code. If
the caller can act on a refusal (a limit, a bad argument, a missing permission), add a row there
that names the limit and the fix.

## Rate limiting

The API uses the app's KV limiter. There are no Cloudflare ratelimit bindings.
`RATE_LIMITS.API_AUTHED` (per credential) and `RATE_LIMITS.API_ANON` (per IP, counted only on
failed authentication) are in `src/utils/with-rate-limit.ts`. `src/api/middleware/rate-limit.ts`
applies them.

Every response states the counted bucket with the `RateLimit-Limit`, `RateLimit-Remaining`, and
`RateLimit-Reset` fields of draft-polli-ratelimit-headers-02. `src/lib/api/rate-limit-headers.ts`
formats them. A 429 describes the bucket that refused it. When the limiter is off (non-prod,
`APP_TEST_MODE`), the API sends no headers.

## No request scope in the API and MCP entrypoints

Both are plain Worker handlers with no App Router request scope. In shared `src/lib/**` and
`src/utils/**` code, `getTranslations` from `@/i18n/server` throws, so use `getTranslator` from
`@/i18n/translator`. `cookies()` and `headers()` throw unless a principal check returns first, as
in `getUserLocale`. `src/lib/api/shared-service-imports.test.ts` guards the import half.

## MCP derivation

The tools come from the document. Do not write them by hand. To change them:

- `MCP_TOOL_OVERRIDES`: rename, describe again, or hide a tool by `operationId`.
- `...hiddenFromMcp()` in a route's `apiOperation`: hide it at the endpoint.
- `registerCustomTools` in `src/mcp/index.ts`: add a tool with no REST equivalent.

The derivation reads the build-time document. `src/mcp/index.ts` memoizes it per isolate, with the
compiled tool schemas. The transport is stateless, so every JSON-RPC POST builds the server again
and registers every tool. `fromJsonSchema` compiles a validator. Do not move that work or the
document to runtime. See [`worker-hot-path-and-bundle-size.md`](worker-hot-path-and-bundle-size.md).

Tool calls run in-process through `apiApp.fetch` inside `runWithPrincipal`. A Worker cannot fetch
its own URL (error 1042).

To add or change an agent client, edit `src/constants/agent-clients.ts`. Snippets are code and are
not translated. Only the text around them is localized.

## KV prefixes

Both registries live in `src/constants/kv-prefixes.ts`, and `APP_KV_PREFIXES` is the authoritative
list. App code owns `apikey:`, `oauthgrant:`, and `oauthgrant-gen:` alongside the pre-existing
`session:`, `rate-limit:`, `webauthn-challenge:`, `password-reset:`, `email-verification:`,
`md-page:`, and `vinext-cache*`.

`oauthgrant-gen:` holds one generation stamp per user. Every grant snapshot records its stamp. So a
purge writes one new stamp and does not need to list the user's snapshots. A read accepts the
snapshot when the two stamps match, and also when no stamp key exists, because the stamp outlives
every snapshot written before it. API-key snapshots get no stamp: their bearer path knows only the
key hash, and a per-user key would need a second round trip. D1 supplies the user's key hashes
instead.

The old `apikey-user:` and `oauthgrant-user:` index prefixes are gone. Their keys had the snapshot
TTL (300 seconds or less: `API_KEY_CACHE_TTL_SECONDS` in `src/constants.ts` and
`OAUTH_GRANT_CACHE_TTL_SECONDS` in `src/constants/oauth.ts`). So the old keys expire, and no cleanup
job is necessary.

`OAUTH_RESERVED_KV_PREFIXES` (`client:`, `grant:`, `token:`, `enterprise-jti:`) belongs to
`@cloudflare/workers-oauth-provider`. Do not read or write those keys from app code. `OAUTH_KV` is a
second binding on the same namespace, because the library hard-codes that name. The two prefix sets
must not overlap. `src/lib/oauth/kv-prefixes.test.ts` checks this. On every library upgrade, audit
its key use again, including its `list()` prefixes.

The audit also checks whether each library `put` carries a TTL, and which config makes it
conditional. Known gaps: the library drops the grant TTL when `refreshTokenTTL` is undefined, and
it writes `client:` with no TTL from `helpers.createClient()` and `grant:` with no TTL on the
implicit flow.

## The reference UI at /docs/api

Do not add a spec viewer or a spec-rendering dependency (Scalar, Swagger UI). They ship a
browser bundle of several megabytes. `page.tsx` renders every operation on the server from
`buildApiReferenceView` (pure, in `src/lib/api/reference-model.ts`). The only client JavaScript is
the filter and the copy buttons.

- The render components are in `src/app/[locale]/(marketing)/docs/api/_components/`. The server
  renders field rows, JSON examples, and the `curl` snippet. Example syntax colors are added during
  serialization, with no highlighter.
- The client filter does not render the document again. It hides nodes by the `data-api-*`
  attributes in `api-reference-dom.ts`, so the operations stay in the HTML for crawlers and readers
  without JavaScript. Both sides must use that module.
- Put presentation rules (nullable unions, nesting depth, example values, the shared error shape)
  in the view model with a unit test, not in JSX.

## Docs search over these pages

`searchDocs` in `src/lib/cms/cms-search.ts` merges two sources. CMS entries come from the FTS5
table `cms_entry_search`, which joins `cms_entry` and holds only CMS rows.
`src/lib/cms/docs-route-search.ts` matches the pages above, and every operation in `/docs/api`, in
memory.

- Route text comes from the locale catalog, not from JSX. `DOCS_ROUTE_MESSAGE_NAMESPACES` maps each
  `DocsRouteId` to its namespace under `Client.Docs`. The index takes every string and nested
  content tree, such as `ApiErrors.codes`. A new docs route needs a line there (TypeScript requires
  it). New text on an existing page needs nothing.
- Operations are indexed from the build-time document by `operationId`, path, method, tags, and
  scope. A hit links to `${API_DOCS_PATH}#${operationAnchorId(operationId)}`, the same anchor that
  the page renders. That helper is in `openapi-walk.ts` so both sides use it.
- Both sources tokenize through `src/lib/cms/search-tokens.ts`. Route hits have no bm25 score, so
  they sort by match strength: a title or heading hit ranks above the CMS rows, and a body-only hit
  ranks below them.
- Route search does not depend on the CMS `enableSearch` flag. These pages exist in a fork that
  turns off CMS search.
- Unit tests resolve `virtual:api-openapi-document` to `tests/fixtures/api-openapi-document.ts`
  (aliased in `vitest.unit.config.ts`); the real document needs the vite plugin in `tools/`.

## Docs surfaces to keep in sync

`/docs/api`, `/docs/api/errors`, `/docs/authentication`, and `/docs/mcp` are app routes under
`src/app/[locale]/(marketing)/docs/`, not CMS documents. Their navigation links are in
`docs-navigation-chrome.tsx` and `mobile-docs-nav.tsx`. The fork guide,
[`extending-api-and-mcp.md`](extending-api-and-mcp.md), is not a route, because search engines would
index it on every deployed fork.

When the public surface changes, update `src/lib/cms/build-llms-txt.ts` and `src/app/sitemap.ts`.
`api_key` and `oauth_app` follow the same migration rules as every other table: no database
defaults, nullable columns, and one migration per commit.
