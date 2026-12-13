import type { Route } from "next"
import { KV_PROPAGATION_SECONDS } from "@/constants/oauth"

export const SITE_NAME = "SaaS Template"
export const SITE_URL =
  process.env.NEXT_PUBLIC_SITE_URL ||
  (process.env.NODE_ENV === "production"
    ? "https://nextjs-saas-template.lubomirgeorgiev.com"
    : "http://localhost:3000")
export const GITHUB_REPO_URL = "https://github.com/LubomirGeorgiev/cloudflare-workers-nextjs-saas-template"

// API key format. Rebrand these prefixes when forking: secret scanners attribute a leaked key to
// whoever owns the prefix, so borrowing another vendor's shape (e.g. `sk_live_`) misroutes reports.
export const API_KEY_PREFIX_LIVE = "saas_live_";
export const API_KEY_PREFIX_TEST = "saas_test_";
// Internal keys have their own prefix, so a leaked one is easy to recognize. It extends the live
// prefix, so a scanner rule for `saas_live_` still catches it.
export const API_KEY_PREFIX_ADMIN = `${API_KEY_PREFIX_LIVE}admin_`;
export const API_KEY_SECRET_BYTES = 32;
export const API_KEY_NAME_MAX_LENGTH = 100;
export const API_KEY_MAX_EXPIRY_DAYS = 365;
export const API_KEY_EXPIRY_DAY_OPTIONS = [30, 90, API_KEY_MAX_EXPIRY_DAYS];
export const MAX_API_KEYS_PER_USER = 20;
export const MAX_API_KEYS_PER_TEAM = 20;

/**
 * Live OAuth grants per account. Every consent adds a grant, so the cap evicts the oldest instead of
 * refusing the new connection. The consent screen names the app that will be removed.
 */
export const MAX_OAUTH_GRANTS_PER_USER = 20;
// Revocation deletes the KV entry, so the worst-case acceptance window is this TTL plus KV
// propagation. Keep it short enough that the UI copy stays honest.
export const API_KEY_CACHE_TTL_SECONDS = 300;
// The one number every revocation notice states, so the settings, dialog, and docs agree.
export const API_KEY_REVOCATION_MAX_MINUTES = Math.ceil(
  (API_KEY_CACHE_TTL_SECONDS + KV_PROPAGATION_SECONDS) / 60,
);
// Bump when the cached API-key snapshot shape or its permission semantics change. v2: the stored
// `teamId` became the key's enforced audience, so v1 snapshots must not be read under the new rules.
// v3: the snapshot carries `bannedAt`, and a v2 entry cannot report a ban it never stored.
export const CURRENT_API_KEY_CACHE_VERSION = 3;

// Public machine API (Hono app in `src/api/`). The base path is edge-routed in
// `worker-entrypoint.ts`, is the OpenAPI `servers` entry, and is what the docs UI reads.
export const API_V1_BASE_PATH = "/api/v1";
// Cap on one JSON request body to the public and admin APIs (`apiValidator`). The largest body
// today is a few KiB; raise this when a fork adds an operation that takes more.
export const API_JSON_BODY_MAX_BYTES = 64 * 1024;
// Cap on a Stripe webhook body. Real events are far smaller; a refused event makes Stripe retry,
// so keep this generous rather than tight.
export const STRIPE_WEBHOOK_BODY_MAX_BYTES = 1024 * 1024;
export const LLMS_TXT_PATH = "/llms.txt";
// File-local: `LLMS_DESCRIBED_BY_RELATION.href` is the one URL every consumer reads.
const LLMS_TXT_URL = `${SITE_URL}${LLMS_TXT_PATH}`;
// One definition of the root llms.txt relation. A Markdown response advertises it alone; HTML
// advertises it as part of `HTML_DISCOVERY_RELATIONS` below.
export const LLMS_DESCRIBED_BY_RELATION = {
  href: LLMS_TXT_URL,
  rel: "describedby",
  type: "text/plain",
} as const;

// The `.md` twin's media type and URL suffix. They live here, not next to the Markdown code, so
// the `Accept` prefilter in `worker-entrypoint.ts` can compare against the real value: that gate
// runs on every page request, and this module is already on the entry's static graph.
export const MARKDOWN_CONTENT_TYPE = "text/markdown";
export const MARKDOWN_EXTENSION = ".md";
// The other two media types the edge compares against or stamps. They share this home so the HTML
// gate in `worker-entrypoint.ts`, the API catalog, and the OpenAPI document use the same values.
export const HTML_CONTENT_TYPE = "text/html";
export const JSON_CONTENT_TYPE = "application/json";
// Both representations of a Markdown-capable URL send this `Vary` field, so a cache can key them
// apart. It lives here so the 303 and the HTML `Link` stamp read it without importing each other.
// Keep the value lowercase: the append guard compares it against normalized `Vary` tokens.
export const ACCEPT_VARY_FIELD = "accept";
export const API_OPENAPI_SPEC_PATH = `${API_V1_BASE_PATH}/openapi.json`;
// The document is a static read, so only the safe methods serve it. Shared by the Hono route and
// the edge fast path in `worker-entrypoint.ts`: anything else must fall through to the auth chain.
export const API_OPENAPI_SPEC_METHODS = ["GET", "HEAD"] as const;
export const API_DOCS_PATH = "/docs/api";
// Dereferenceable target of the RFC 9457 `type` member: one anchor per stable error code.
export const API_ERRORS_DOCS_PATH = `${API_DOCS_PATH}/errors`;
export const API_AUTH_DOCS_PATH = "/docs/authentication";
// Remote MCP server (Streamable HTTP). Mounted on the OAuth provider in `worker-entrypoint.ts`, so
// it accepts an API key or an OAuth access token; this is the URL users paste into agent clients.
export const MCP_PATH = "/mcp";
export const MCP_DOCS_PATH = "/docs/mcp";

// ---------------------------------------------------------------------------
// Internal admin surface. These paths are not advertised anywhere public. Authorization comes from
// `assertAdminPrincipal`, not from the paths being hidden. See docs/api-and-mcp-internals.md.
// ---------------------------------------------------------------------------
// The limit for an unvalidated scope string before the catalog check. Real scope names are shorter.
export const API_SCOPE_NAME_MAX_LENGTH = 64;
export const ADMIN_API_BASE_PATH = "/api/admin/v1";
export const ADMIN_MCP_PATH = "/mcp/admin";
// The internal document. Served only to an admin cookie session or an admin bearer credential, and
// refused with no `WWW-Authenticate` challenge, so reading it still needs staff access rather than
// the path. Edge-routed in `worker-entrypoint.ts`; the admin panel's reference page links it.
export const ADMIN_API_OPENAPI_PATH = `${ADMIN_API_BASE_PATH}/openapi.json`;
// The heartbeat ping route is `<this>/<check name>`. The heartbeats page shows it in a curl line.
export const ADMIN_API_HEARTBEATS_SEGMENT = "heartbeats";
// Version of the published API contract, not of the app; it is the OpenAPI `info.version`.
export const API_VERSION = "1.0.0";
// RFC 9727. One document naming every API this deployment publishes — the REST API and the MCP
// server — as an RFC 9264 linkset, so an agent that knows only the origin can find both. Built from
// these constants and served at the edge; advertised on HTML the two ways llms.txt is.
export const API_CATALOG_PATH = "/.well-known/api-catalog";
export const API_CATALOG_CONTENT_TYPE = "application/linkset+json";
// The catalog is a static read like the OpenAPI document, so only the safe methods serve it.
// Shared by the edge fast path in `worker-entrypoint.ts` and its test: anything else falls through.
export const API_CATALOG_METHODS = ["GET", "HEAD"] as const;
// File-local: every consumer reads the relation through `HTML_DISCOVERY_RELATIONS` below.
const API_CATALOG_RELATION = {
  href: `${SITE_URL}${API_CATALOG_PATH}`,
  rel: "api-catalog",
  type: API_CATALOG_CONTENT_TYPE,
} as const;
// One definition of what every HTML response advertises, in the order it advertises them. Two
// channels carry the set — the `Link` header the Worker stamps and the `<link>`s the shell renders
// — so a new relation goes here and reaches both, instead of reaching one and drifting.
export const HTML_DISCOVERY_RELATIONS = [LLMS_DESCRIBED_BY_RELATION, API_CATALOG_RELATION] as const;
// OAuth 2.1 endpoints. `/oauth/authorize` is our own consent page; the other two are implemented
// by @cloudflare/workers-oauth-provider, which wraps the Worker in `worker-entrypoint.ts`.
export const OAUTH_AUTHORIZE_PATH = "/oauth/authorize";
export const OAUTH_TOKEN_PATH = "/oauth/token";
export const OAUTH_REGISTER_PATH = "/oauth/register";
// The only methods issuance throttling charges. Shared by the gate that enforces it and the edge
// pre-check in `worker-entrypoint.ts`, so widening it can never silently exempt the entrypoint.
export const OAUTH_ISSUANCE_THROTTLED_METHODS: readonly string[] = ["POST"];
// RFC 9728. Advertised on every 401 so MCP/OAuth clients can discover the authorization server.
export const OAUTH_PROTECTED_RESOURCE_PATH = "/.well-known/oauth-protected-resource";
// Kill switch for open dynamic client registration (RFC 7591), like I18N_ENABLED. With DCR off,
// agents use CIMD or a manual client. Unverified clients get only DCR_ALLOWED_SCOPES either way.
export const OAUTH_OPEN_DCR_ENABLED = true;
// Server-side OAuth lifecycle tuning (token/registration lifetimes, cron sweep budgets, grant
// cache) lives in `constants/oauth.ts`; new server knobs belong there, not here. Re-exported
// because the rest of the app already looks for constants at this path.
export * from "@/constants/oauth";
// Both KV key-space registries live in `constants/kv-prefixes.ts` — import them from there.

export const SITE_DOMAIN = new URL(SITE_URL).hostname
// Compared against SITE_DOMAIN by `isLocalhost`, and by the deploy guard in
// `scripts/check-deploy-site-url.mjs`. `URL.hostname` keeps the brackets on an IPv6 literal.
export const LOCAL_HOSTNAMES: readonly string[] = ["localhost", "127.0.0.1", "[::1]"];
export const PASSWORD_RESET_TOKEN_EXPIRATION_SECONDS = 24 * 60 * 60 // 24 hours
export const EMAIL_VERIFICATION_TOKEN_EXPIRATION_SECONDS = 24 * 60 * 60 // 24 hours
export const MAX_SESSIONS_PER_USER = 5;
export const MAX_TEAMS_CREATED_PER_USER = 3;
export const MAX_TEAMS_JOINED_PER_USER = 10;
export const TEAM_INVITATION_EXPIRY_DAYS = 7;
export const SESSION_COOKIE_NAME = "session";
export const AUTH_SESSION_PRESENT_COOKIE_NAME = "auth_session_present";
export const GOOGLE_OAUTH_STATE_COOKIE_NAME = "google-oauth-state";
export const GOOGLE_OAUTH_CODE_VERIFIER_COOKIE_NAME = "google-oauth-code-verifier";
// The locale the Google sign-in started in. The callback path is bare, so its own locale can differ.
export const GOOGLE_OAUTH_LOCALE_COOKIE_NAME = "google-oauth-locale";

// Master switch for internationalization. When false, the app serves only DEFAULT_LOCALE: the
// `/<locale>` prefixed routes, language switcher, hreflang/alternate meta tags, per-locale sitemap entries,
// and Accept-Language locale detection are all disabled. The translation layer still powers UI strings from the default catalog, so single-language sites keep working.
export const I18N_ENABLED = true;

// Master switch for the EU consumer right of withdrawal: the checkout consent box, the order
// confirmation email, and the withdrawal button on the billing page. When false, checkout and
// billing behave as before. The rules and the fork seams are in `src/lib/billing/eu-withdrawal-seams.ts`.
export const EU_WITHDRAWAL_ENABLED = false;

export const DAY_IN_MS = 24 * 60 * 60 * 1000;
export const BLOG_POSTS_PER_PAGE = 12;
export const REDIRECT_AFTER_SIGN_IN = "/dashboard" as Route;
// App routes that more than one server action revalidates. API keys render on both surfaces, so a
// team key write has to invalidate the team page as well as the settings page.
export const SETTINGS_API_MCP_PATH = "/settings/api-mcp" satisfies Route;
export const TEAMS_DASHBOARD_PATH = "/dashboard/teams" satisfies Route;
export const TEAM_INVITE_PATH = "/team-invite" satisfies Route;
export const ADMIN_OAUTH_APPS_PATH = "/admin/oauth-apps" satisfies Route;
/** Staff-only reference for the internal admin API and MCP endpoints, and where their keys are minted. */
export const ADMIN_API_DOCS_PATH = "/admin/api" satisfies Route;
export const ADMIN_USERS_PATH = "/admin/users" satisfies Route;
// The users list is the admin home page; `ADMIN_USERS_PATH` has only the page of one user.
export const ADMIN_USERS_LIST_PATH = "/admin" satisfies Route;
export const ADMIN_TEAMS_PATH = "/admin/teams" satisfies Route;
export const ADMIN_BLOCKED_EMAILS_PATH = "/admin/blocked-emails" satisfies Route;
export const ADMIN_JOBS_PATH = "/admin/jobs" satisfies Route;
export const ADMIN_ALERTS_PATH = "/admin/alerts" satisfies Route;
export const ADMIN_SYSTEM_PATH = "/admin/system" satisfies Route;
export const ADMIN_HEARTBEATS_PATH = "/admin/heartbeats" satisfies Route;
export const ADMIN_NOTIFICATIONS_PATH = "/admin/notifications" satisfies Route;
// DeepSeek V4.1 Flash: chat-completions model for CMS SEO descriptions and translation. Needs Workers Paid.
// Not in the generated AiModels yet, so AI.run takes its untyped overload for unknown model names.
export const DEFAULT_AI_MODEL = '@cf/deepseek-ai/deepseek-v4.1-flash-1017' as const;

// CMS Image Upload Configuration
export const CMS_IMAGES_BASE_PATH = "cms-images" as const;
export const CMS_IMAGES_API_ROUTE = `/api/${CMS_IMAGES_BASE_PATH}` as const;
export const IMAGE_OPTIMIZATION_PATH = "/_next/image";
export const CMS_IMAGE_MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
// Allow multipart metadata in addition to the largest supported image.
export const SERVER_ACTION_BODY_SIZE_LIMIT = CMS_IMAGE_MAX_FILE_SIZE + 1024 * 1024;
export const CMS_ALLOWED_IMAGE_TYPES = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/svg+xml",
] as const;

/**
 * Versions kept per entry. Every save copies the whole entry body into a new row, so history is the
 * fastest-growing thing in the database — uncapped, one heavily edited post outweighs every other
 * table. The newest N are kept and older ones are dropped as each new one lands.
 */
export const CMS_ENTRY_VERSION_HISTORY_LIMIT = 20;

export const CMS_SEO_DESCRIPTION_MAX_LENGTH = 160;
export const CMS_TITLE_MAX_LENGTH = 255;
export const CMS_TAG_NAME_MAX_LENGTH = 100;
export const CMS_TAG_DESCRIPTION_MAX_LENGTH = 1000;
// One ceiling for every stored CSS colour token (tag badge, navigation icon). A colour is a
// short token like `#3b82f6` or `currentColor`, never free text.
export const CMS_COLOR_MAX_LENGTH = 32;
export const CMS_MEDIA_ALT_MAX_LENGTH = 1000;
export const CMS_NAVIGATION_TITLE_MAX_LENGTH = 255;
// Collection caps: an unbounded array is unbounded work per request, the same problem as an
// unbounded string. Generous enough that no real editor hits them.
export const CMS_MAX_TAGS_PER_ENTRY = 50;
export const CMS_MAX_NAVIGATION_NODES = 500;
export const CMS_MAX_SLUGS_PER_LOOKUP = 200;

// Navigation node icons. The admin picks an Iconify key ("lucide:house") and the server pins the
// SVG body onto the row, so the public render never calls the icon service.
export const CMS_ICON_KEY_MAX_LENGTH = 100;
export const CMS_ICON_BODY_MAX_LENGTH = 16 * 1024; // brand logos run to a few KiB
export const CMS_ICON_SEARCH_QUERY_MAX_LENGTH = 64;
// Kept per icon set, so the picker shows every set that matched instead of the one set the
// upstream ranking happens to favour. Times the set count, this is the whole result payload.
export const CMS_ICON_SEARCH_RESULTS_PER_SET = 12;
// Shorter than the 7-day `immutable` max-age the Iconify API sends, so new icons reach the picker sooner.
export const CMS_ICON_SEARCH_CACHE_TTL_SECONDS = 3 * 24 * 60 * 60;
// Names per document request. They ride in the `icons=` query string, so this times
// `CMS_ICON_KEY_MAX_LENGTH` has to stay under the ~16 KB URL limit common proxies apply.
export const CMS_ICON_NAMES_PER_SET_REQUEST = 64;

// An admin-uploaded SVG, parsed into the same body shape as an Iconify icon. This limits the full
// document before minification, so it is larger than `CMS_ICON_BODY_MAX_LENGTH`.
export const CMS_ICON_UPLOAD_MAX_LENGTH = 64 * 1024;
// The readable half of a `custom:{slug}-{hash}` key, before the fingerprint is appended.
export const CMS_CUSTOM_ICON_SLUG_MAX_LENGTH = 48;

// Every free-form string a caller can send states a maximum. Without one a request can spend our
// CPU, D1 row budget, and KV value size for free, so these are the shared ceilings for the kinds
// of string that have no domain limit of their own; anything with a real limit gets its own above.
export const ID_MAX_LENGTH = 255;
export const TOKEN_MAX_LENGTH = 512;
export const EMAIL_MAX_LENGTH = 255;
// Turnstile documents its response token as up to 2048 characters.
export const CAPTCHA_TOKEN_MAX_LENGTH = 2048;
// The whole OAuth authorize query string, round-tripped through the consent form.
export const OAUTH_QUERY_MAX_LENGTH = 4096;
// An in-app path plus query that a flow sends the user back to, such as a team-invite link.
export const RETURN_TO_MAX_LENGTH = 2048;
export const SEARCH_QUERY_MAX_LENGTH = 100;
export const SLUG_MAX_LENGTH = 255;

// Shared by every schema that collects a person's name (sign-up, passkey registration, profile
// settings) so the limit and its validation copy stay in one place.
export const NAME_MIN_LENGTH = 1;
export const NAME_MAX_LENGTH = 255;

// Ban and unban each record a staff-only internal reason and an optional external one the
// account holder is sent verbatim. One ceiling for both: they are the same kind of bounded free
// text, and both ride on a queue payload that has to stay small.
export const BAN_REASON_MAX_LENGTH = 1000;

// Column and input limits for admin alert ingest, heartbeat checks, and push devices.
export const INGEST_CODE_MAX_LENGTH = 64;
// The same limit as an alert code: the name is one segment of the ping URL.
export const HEARTBEAT_NAME_MAX_LENGTH = INGEST_CODE_MAX_LENGTH;
export const PUSH_ENDPOINT_MAX_LENGTH = 2048;
// A P-256 public key is 65 bytes (87 base64url characters). The auth secret is 16 bytes (22).
export const PUSH_P256DH_MAX_LENGTH = 128;
export const PUSH_AUTH_MAX_LENGTH = 64;
export const PUSH_DEVICE_NAME_MAX_LENGTH = 64;
// The longest admin alert comment, with its mention tokens.
export const ADMIN_ALERT_COMMENT_BODY_MAX_LENGTH = 4000;
// The most recent ban/unban events the admin card and the internal listing return for one user.
export const USER_BAN_EVENT_PAGE_SIZE = 20;
// What staff type into the blocklist form: `spam@example.com`, `*@example.com`, or
// `*@*.example.com`. Two characters wider than an address so the wildcard prefix always fits.
export const BLOCKED_EMAIL_PATTERN_MAX_LENGTH = 255;
// Why a pattern is on the blocklist. Staff-only free text, never shown to a would-be registrant.
export const BLOCKED_EMAIL_REASON_MAX_LENGTH = 1000;
// Bounds the parent-domain candidate list the blocklist matcher builds for one address, so a
// hostile address with hundreds of labels cannot turn one lookup into hundreds of bound values.
export const MAX_EMAIL_DOMAIN_LABELS = 10;

// Shared by team create and team rename so both paths enforce one limit.
export const TEAM_NAME_MAX_LENGTH = 100;
export const TEAM_DESCRIPTION_MAX_LENGTH = 1000;

// Pagination for every admin table. The default and max are also the server-side API contract,
// declared explicitly so that editing or reordering the presentational dropdown list cannot
// silently change what the server accepts; `src/constants.test.ts` keeps the three in step.
export const DEFAULT_ADMIN_TABLE_PAGE_SIZE = 10;
export const MAX_ADMIN_TABLE_PAGE_SIZE = 500;
export const ADMIN_TABLE_PAGE_SIZE_OPTIONS = [10, 20, 30, 40, 50, 100, 300, 500];

// Cloudflare takes at most 100 purge operations per zone purge request, on every plan.
export const ZONE_PURGE_TAGS_PER_REQUEST = 100;

// Vinext's data cache ignores a longer tag (`MAX_TAG_LENGTH` in `vinext/dist/utils/encode-cache-tag`),
// so the tag builder and the purge use this one bound. Cloudflare allows 1,024.
export const CACHE_TAG_MAX_LENGTH = 256;
