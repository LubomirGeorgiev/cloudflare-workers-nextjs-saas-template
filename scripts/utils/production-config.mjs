// What a fork must change before its first deploy. Each value is the one that the template ships.
const TEMPLATE_NAME = "cloudflare-workers-nextjs-saas-template";
const TEMPLATE_DOMAIN = "lubomirgeorgiev.com";
const TEMPLATE_API_KEY_PREFIX = '"saas_live_"';

/** Every reason why this configuration must not go to production. An empty list means that it can. */
export function findProductionConfigProblems({ packageJson, wrangler, constantsSource, siteUrl }) {
  const vars = wrangler.vars ?? {};
  const queues = [...(wrangler.queues?.producers ?? []), ...(wrangler.queues?.consumers ?? [])];
  const senders = (wrangler.send_email ?? []).flatMap((binding) => binding.allowed_sender_addresses ?? []);
  const siteHostname = new URL(siteUrl).hostname;
  const checks = [
    [packageJson.name === TEMPLATE_NAME, "package.json: `name` is still the template name."],
    [wrangler.name === TEMPLATE_NAME, "wrangler.jsonc: `name` is still the template name."],
    [queues.some(({ queue }) => queue.startsWith(TEMPLATE_NAME)), "wrangler.jsonc: a queue still has the template name."],
    [
      new Set(queues.map(({ queue }) => queue)).size > 1,
      "wrangler.jsonc: the queue producer and the queue consumer name different queues.",
    ],
    [siteHostname.endsWith(TEMPLATE_DOMAIN), "src/constants.ts: `SITE_URL` is still the template domain."],
    [
      !(wrangler.routes ?? []).some(({ pattern }) => pattern === siteHostname),
      `wrangler.jsonc: no route has the host of \`SITE_URL\` (${siteHostname}).`,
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
      [vars.EMAIL_FROM, vars.EMAIL_REPLY_TO].some((address) => address?.endsWith(TEMPLATE_DOMAIN)),
      "wrangler.jsonc: an email address is still on the template domain.",
    ],
    [
      constantsSource.includes(TEMPLATE_API_KEY_PREFIX),
      "src/constants.ts: `API_KEY_PREFIX_LIVE` is still the template prefix, so a leaked key points to the template.",
    ],
  ];

  return checks.filter(([isProblem]) => isProblem).map(([, message]) => message);
}
