// What a fork must change before its first deploy. Each value is the one that the template ships.
const TEMPLATE_NAME = "cloudflare-workers-nextjs-saas-template";
const TEMPLATE_DOMAIN = "lubomirgeorgiev.com";
const TEMPLATE_API_KEY_PREFIX = '"saas_live_"';
const TEMPLATE_ACCOUNT_ID = "0d5667a195a90458761fe59fca898f9c";
const TEMPLATE_D1_ID = "db968793-55f4-481e-b281-7e1907a775b1";
const TEMPLATE_KV_ID = "e922d6e22f4a46b6a92be653e90c6ca1";

// The app falls back to this URL when no `NEXT_PUBLIC_SITE_URL` is set.
const SITE_URL_FALLBACK = /NODE_ENV === "production"\s*\?\s*"([^"]+)"/;

/**
 * Every reason why this configuration must not go to production. An empty list means that it can.
 * `siteUrlOverride` is `NEXT_PUBLIC_SITE_URL`, which the app prefers to the URL in its constants.
 */
export function findProductionConfigProblems({ packageJson, wrangler, constantsSource, siteUrlOverride }) {
  const vars = wrangler.vars ?? {};
  const producers = (wrangler.queues?.producers ?? []).map(({ queue }) => queue);
  const consumers = (wrangler.queues?.consumers ?? []).map(({ queue }) => queue);
  const senders = (wrangler.send_email ?? []).flatMap((binding) => binding.allowed_sender_addresses ?? []);
  const fallbackHostname = parseHostname(SITE_URL_FALLBACK.exec(constantsSource)?.[1]);
  const siteHostname = siteUrlOverride?.trim() ? parseHostname(siteUrlOverride.trim()) : fallbackHostname;
  const checks = [
    [packageJson.name === TEMPLATE_NAME, "package.json: `name` is still the template name."],
    [wrangler.name === TEMPLATE_NAME, "wrangler.jsonc: `name` is still the template name."],
    [
      wrangler.account_id === TEMPLATE_ACCOUNT_ID,
      "wrangler.jsonc: `account_id` is still the template account.",
    ],
    [
      (wrangler.d1_databases ?? []).some(({ database_id }) => database_id === TEMPLATE_D1_ID),
      "wrangler.jsonc: a D1 `database_id` is still the template database.",
    ],
    [
      (wrangler.kv_namespaces ?? []).some(({ id }) => id === TEMPLATE_KV_ID),
      "wrangler.jsonc: a KV `id` is still the template namespace.",
    ],
    [
      (wrangler.r2_buckets ?? []).some(({ bucket_name }) => bucket_name === TEMPLATE_NAME),
      "wrangler.jsonc: an R2 `bucket_name` is still the template bucket.",
    ],
    [
      [...producers, ...consumers].some((queue) => queue.startsWith(TEMPLATE_NAME)),
      "wrangler.jsonc: a queue still has the template name.",
    ],
    [
      producers.some((queue) => !consumers.includes(queue)),
      "wrangler.jsonc: a queue producer has no consumer with the same queue name.",
    ],
    [siteHostname === undefined, "The site URL is missing or not valid. Set the production URL of `SITE_URL` in src/constants.ts."],
    [
      [siteHostname, fallbackHostname].some(isTemplateHostname),
      "src/constants.ts: the site URL is still on the template domain, so links in emails go there.",
    ],
    [
      siteHostname !== undefined && !(wrangler.routes ?? []).some((route) => routeCoversHostname({ route, hostname: siteHostname })),
      `wrangler.jsonc: no route has the host of the site URL (${siteHostname}).`,
    ],
    [
      vars.CLOUDFLARE_ACCOUNT_ID !== wrangler.account_id,
      "wrangler.jsonc: `vars.CLOUDFLARE_ACCOUNT_ID` differs from `account_id`, so a CMS publish cannot purge other data centers.",
    ],
    [
      !senders.includes(vars.EMAIL_FROM),
      "wrangler.jsonc: `send_email[].allowed_sender_addresses` does not hold `vars.EMAIL_FROM`.",
    ],
    [
      [vars.EMAIL_FROM, vars.EMAIL_REPLY_TO].some((address) => isTemplateHostname(address?.split("@").at(-1))),
      "wrangler.jsonc: an email address is still on the template domain.",
    ],
    [
      constantsSource.includes(TEMPLATE_API_KEY_PREFIX),
      "src/constants.ts: `API_KEY_PREFIX_LIVE` is still the template prefix, so a leaked key points to the template.",
    ],
  ];

  return checks.filter(([isProblem]) => isProblem).map(([, message]) => message);
}

function parseHostname(url) {
  return url && URL.canParse(url) ? new URL(url).hostname : undefined;
}

function isTemplateHostname(hostname) {
  return hostname === TEMPLATE_DOMAIN || hostname?.endsWith(`.${TEMPLATE_DOMAIN}`) === true;
}

// Wrangler accepts a string or an object, and a pattern can hold a path and a leading wildcard.
function routeCoversHostname({ route, hostname }) {
  const pattern = typeof route === "string" ? route : route?.pattern ?? "";
  const [routeHostname] = pattern.split("/");

  return routeHostname.startsWith("*") ? hostname.endsWith(routeHostname.slice(1)) : routeHostname === hostname;
}
