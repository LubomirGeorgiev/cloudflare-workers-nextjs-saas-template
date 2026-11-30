# Extending the API and MCP in your fork

The REST API, the OpenAPI document, and the agent tool surface are one pipeline: describe an
endpoint once and it appears in all three. This page is the map of where each kind of change
belongs.

Related surfaces on the deployed site: `/docs/authentication` for how credentials work, and
`GET /api/v1/openapi.json` for the generated OpenAPI document.

## Adding an endpoint

Mount your own router on `registerCustomRoutes`. It gets bearer authentication, the bridge that
lets the service layer authorize a bearer caller, per-credential rate limiting, and problem+json
errors. Handlers call the same service functions as the app's server actions. Do not implement the
rules again.

Declare the operation itself with the `apiOperation` helper, spread ahead of the route's validators:

```ts
router.post(
  "/widgets",
  ...apiOperation({
    operationId: "createWidget",
    tags: [API_TAGS.widgets],
    summary: "Create a widget",
    description: "What the operation does, changes, and returns.",
    scope: "widgets:write",
    audience: "account",
    responses: { 201: jsonResponse({ description: "The created widget.", schema: widgetSchema }) },
  }),
  apiValidator("json", createWidgetSchema),
  async (c) => c.json(await createWidget(c.req.valid("json")), 201),
);
```

The policy is stated once. From it the helper emits the OpenAPI `security` metadata, the shared
failure responses every operation documents, and the guard that enforces the scope and the audience
— in that order, ahead of any validator, so a caller that may not call the operation at all never
learns its request schema from a 400. Only success responses go in `responses`.

## Schemas and scopes

Request and response schemas are Valibot, live with the other API schemas, and are converted to
JSON Schema for the document — so one definition validates the request, documents it, and types the
agent tool. Every operation declares the scope it needs; new scopes go in the catalog, which the
consent screen, the security schemes, and the tool filter all read.

## Audience

An API key created for a team can act only on that team. So every operation declares an audience
with its scope:

- `"account"` for account operations (profile, sessions, key management, team creation).
- `"team"` for an operation on a team through a `teamId` path parameter.
- `"any"` for the few operations that serve both and narrow their own result.

A route that declares no audience fails the route-table audit in the API integration tests. Like a
scope, an audience only narrows the owner's permissions. The API still checks team permissions
against D1 on every request.

`scope` is required. Write `null` only for a read-only operation that must answer any caller.
`getCredential` is the only such operation in the template, and the route-table audit fails any
other operation that declares `null`. Everything else names a scope.

A scope reachable only by `"account"` operations is flagged `accountOnly` in the catalog, and a
team key can neither be granted it nor resolve with it. Add a scope and you have to set the flag;
add a team route under an existing account-only scope and the route-table audit fails until you
clear it.

The declaration also reaches the generated document as `x-audience`, which is how `tools/list`
hides account-level tools from a team-scoped credential. An operation that reaches the document
some other way, without `apiOperation`, fails closed and is read as `"account"` — so a custom team
route must go through the helper to stay visible to team credentials.

## Trusted OAuth client identity

Prefer a stable identity for an integration you intend to trust. A Client ID Metadata Document
(CIMD) uses an HTTPS document URL as the client ID, binds the displayed identity to that domain,
and has no expiring DCR record to renew. An operator-created client is also stable: create it with
the provider's `createClient()` helper and mirror its public metadata in D1 with
`registrationSource: "portal"`. Store and deliver any returned secret through an appropriate
secret-management flow; the D1 mirror is not secret storage.

Keep open dynamic client registration for clients that do not support either stable path. A DCR
client gets a generated ID and a time-limited provider record; approving that exact ID enrolls it
in renewal. Never merge registrations by name, logo, or redirect URI, and never copy verification
between similar registrations: those fields are self-asserted and can be duplicated by another
client. The admin OAuth-apps page therefore presents CIMD and operator-issued clients as preferred
stable sources and dynamic registration as the compatibility fallback.

## Tools follow endpoints

There is no hand-written tool list. Each documented operation becomes one MCP tool named after its
`operationId`, with input and output schemas from the document. So agents read an operation's
summary and description. Keep `operationId`s stable: a rename renames a tool that clients may
already use.

Path, query, and body fields flatten into one argument object, so they must not share a name (nor
use the reserved `body` argument that holds a non-object request body). The derivation refuses
such an operation with an error that names it and the conflicting fields. Document generation also
derives the tools and discards them, so the conflict fails `pnpm build` and
`pnpm run test:integration`, which also generates the document.

## Where to make each change

A fork can add its own surface in these files, with no edits elsewhere.

| File | What it owns |
| --- | --- |
| `src/api/index.ts` | Mount extra routers on `registerCustomRoutes`; they inherit auth, rate limiting, and error handling. |
| `src/api/operation.ts` | `apiOperation`, where a route declares its scope, audience, and document metadata. |
| `src/schemas/api/` | Valibot request and response schemas for the API routes. |
| `src/lib/api/scopes.ts` | The scope catalog, its descriptions, and the ceiling applied to self-registered OAuth clients. |
| `src/mcp/tool-overrides.ts` | Rename, re-describe, or hide a derived tool, keyed by `operationId`. |
| `src/mcp/index.ts` | `registerCustomTools`, for agent tools that have no REST equivalent. |
| `src/constants/agent-clients.ts` | The connect-your-agent registry rendered in settings and in the MCP docs page; add or update a client here. |

## Keeping it agent-readable

Write route descriptions for a model that has only the document: what the operation does, what it
changes, and what it returns. Do not translate machine responses. Errors have stable codes, not
localized text. Put human copy in the message catalogs and the contract in the schemas.
