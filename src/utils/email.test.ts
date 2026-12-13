import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  EMAIL_VERIFICATION_TOKEN_EXPIRATION_SECONDS,
  PASSWORD_RESET_TOKEN_EXPIRATION_SECONDS,
  SITE_DOMAIN,
  SITE_NAME,
  SITE_URL,
  TEAM_INVITATION_EXPIRY_DAYS,
  TEAMS_DASHBOARD_PATH,
} from "@/constants";
import { EMAIL_LOGO } from "@/constants/logo";
import {
  CONSENT_TEXT_MAX_LENGTH,
  REFUND_DEADLINE_DAYS,
  WITHDRAWAL_PERIOD_DAYS,
  WITHDRAWAL_REFUND_KINDS,
} from "@/constants/eu-withdrawal";
import { LOGO_VERSION } from "@/constants/logo-version";
import { DEFAULT_LOCALE, DEFAULT_TIME_ZONE, LOCALES } from "@/i18n/config";
import { CATALOG_LOADERS, loadCatalog } from "@/i18n/message-catalogs";
import { getTranslator } from "@/i18n/translator";
import { escapeHtml } from "@/utils/escape-html";
import { formatLongDateTime } from "@/utils/format-date";
import { formatPrice } from "@/utils/format-price";
import { absoluteLocalizedUrl } from "@/utils/i18n-urls";
import { selectAdminAlertPath } from "@/lib/admin-alerts/alert-rules";
import {
  EMAIL_TEMPLATE_TYPES,
  PAYMENT_STATUS_EMAIL_TEMPLATES,
  type EmailSendJobPayload,
} from "@/lib/scheduler/jobs";

/** One payload per template, so the shared header is covered for every email the app sends. */
const LOGO_HEADER_PAYLOADS: Extract<EmailSendJobPayload, { locale: string }>[] = [
  {
    to: "user@example.com",
    template: EMAIL_TEMPLATE_TYPES.PASSWORD_RESET,
    locale: DEFAULT_LOCALE,
    data: { resetToken: "reset-token", username: "Ana" },
  },
  {
    to: "user@example.com",
    template: EMAIL_TEMPLATE_TYPES.EMAIL_VERIFICATION,
    locale: DEFAULT_LOCALE,
    data: { verificationToken: "verify-token", username: "Ana" },
  },
  {
    to: "user@example.com",
    template: EMAIL_TEMPLATE_TYPES.TEAM_INVITATION,
    locale: DEFAULT_LOCALE,
    data: { invitationToken: "invite-token", inviterName: "Ana", teamName: "Acme" },
  },
  ...PAYMENT_STATUS_EMAIL_TEMPLATES.map((template) => ({
    to: "owner@example.com",
    template,
    locale: DEFAULT_LOCALE,
    data: { username: "Ana", teamName: "Acme", teamSlug: "acme" },
  })),
  {
    to: "owner@example.com",
    template: EMAIL_TEMPLATE_TYPES.ORDER_CONFIRMATION,
    locale: DEFAULT_LOCALE,
    data: {
      username: "Ana",
      teamName: "Acme",
      teamSlug: "acme",
      planName: "Pro",
      startedAt: "2026-03-01T09:30:00.000Z",
      withdrawal: { windowEndsAt: "2026-03-16T01:00:00.000Z", consent: null },
    },
  },
];

const HOUR_SECONDS = 60 * 60;

// Each expiry the copy states, paired with the constant the token or invitation row uses.
const EXPIRY_COPY_CASES = [
  {
    template: EMAIL_TEMPLATE_TYPES.PASSWORD_RESET,
    catalogKey: "PasswordReset.intro",
    placeholder: "{expirationHours",
    amount: PASSWORD_RESET_TOKEN_EXPIRATION_SECONDS / HOUR_SECONDS,
  },
  {
    template: EMAIL_TEMPLATE_TYPES.EMAIL_VERIFICATION,
    catalogKey: "EmailVerification.secondaryText",
    placeholder: "{expirationHours",
    amount: EMAIL_VERIFICATION_TOKEN_EXPIRATION_SECONDS / HOUR_SECONDS,
  },
  {
    template: EMAIL_TEMPLATE_TYPES.TEAM_INVITATION,
    catalogKey: "TeamInvitation.secondaryText",
    placeholder: "{expirationDays",
    amount: TEAM_INVITATION_EXPIRY_DAYS,
  },
] as const;

const { getCloudflareContextMock, spanAttributes } = vi.hoisted(() => ({
  getCloudflareContextMock: vi.fn(),
  spanAttributes: new Map<string, unknown>(),
}));

vi.mock("server-only", () => ({}));

vi.mock("@/utils/cloudflare-context", () => ({
  getCloudflareContext: getCloudflareContextMock,
}));

// A pass-through span that keeps the attributes, so a test can read the email outcome.
vi.mock("@/utils/trace", () => {
  const span = {
    isTraced: true,
    recordException: () => undefined,
    setAttribute: (key: string, value: unknown) => {
      spanAttributes.set(key, value);
    },
  };

  return { withSpan: ({ run }: { run: (traced: typeof span) => Promise<unknown> }) => run(span) };
});

const { enqueueEmailSendsMock, loadAlertEmailAddressMock, loadCommentEmailAddressMock, localMode } = vi.hoisted(() => ({
  enqueueEmailSendsMock: vi.fn(async (__params: { emails: readonly { payload: unknown; dedupeKey?: string }[] }) => undefined),
  loadAlertEmailAddressMock: vi.fn(async (__userId: string): Promise<string | null> => null),
  loadCommentEmailAddressMock: vi.fn(async (__userId: string): Promise<string | null> => null),
  localMode: { value: false },
}));

vi.mock("@/lib/scheduler/enqueue", () => ({ enqueueEmailSends: enqueueEmailSendsMock }));
vi.mock("@/lib/push/alert-email-recipients", () => ({
  loadAlertEmailAddress: loadAlertEmailAddressMock,
  loadCommentEmailAddress: loadCommentEmailAddressMock,
}));
vi.mock("@/utils/is-local", () => ({
  get isLocalMode() {
    return localMode.value;
  },
}));

const {
  renderTransactionalEmail,
  sendAdminAlertCommentEmails,
  sendAdminAlertEmails,
  sendEmailJob,
  sendTransactionalEmailNow,
} = await import("@/utils/email");
const { EMAIL_SEND_OUTCOMES, EMAIL_SENT_MARKER, selectEmailSendOutcome } = await import("@/utils/email-sent-marker");

const EMAIL_OUTCOME_ATTRIBUTE = "app.email.outcome";

describe("transactional email", () => {
  beforeEach(() => {
    getCloudflareContextMock.mockResolvedValue({ env: {} });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  // A hard-coded duration drifts from the constant; the placeholder makes the copy follow it.
  describe.each(LOCALES)("expiry copy in %s", (locale) => {
    test.each(EXPIRY_COPY_CASES)(
      "states the $template expiry from its constant",
      async ({ template, catalogKey, placeholder, amount }) => {
        const catalog = await loadCatalog(locale);
        const [section, key] = catalogKey.split(".") as [keyof typeof catalog.Emails, string];
        const payload = LOGO_HEADER_PAYLOADS.find((candidate) => candidate.template === template);
        if (!payload) {
          throw new Error(`No payload for ${template}`);
        }

        const renderedEmail = await renderTransactionalEmail({ ...payload, locale });

        expect((catalog.Emails[section] as Record<string, string>)[key]).toContain(placeholder);
        expect(renderedEmail.text).toContain(new Intl.NumberFormat(locale).format(amount));
      },
    );
  });

  test("names the inviter and the team in the invitation subject", async () => {
    const renderedEmail = await renderTransactionalEmail({
      to: "invitee@example.com",
      template: EMAIL_TEMPLATE_TYPES.TEAM_INVITATION,
      locale: DEFAULT_LOCALE,
      data: { invitationToken: "invite-token", inviterName: "Inviter Person", teamName: "Team Name" },
    });

    expect(renderedEmail.subject).toContain("Inviter Person");
    expect(renderedEmail.subject).toContain("Team Name");
  });

  // The "ignore this email" line once sat in the fallback slot, and the plain text once had no URL.
  test.each(LOGO_HEADER_PAYLOADS)("puts the raw URL right after the copy-the-link line in $template", async (payload) => {
    const t = await getTranslator({ locale: DEFAULT_LOCALE, namespace: "Emails" });
    const renderedEmail = await renderTransactionalEmail(payload);
    const lines = renderedEmail.text?.split("\n") ?? [];
    const ctaUrl = expectedCtaUrl(payload);

    expect(lines[lines.indexOf(t("Common.fallbackText")) + 1]).toBe(ctaUrl);
    expect(renderedEmail.html).toContain(`${escapeHtml(t("Common.fallbackText"))}</p>`);
    expect(renderedEmail.html).toContain(`<a href="${escapeHtml(ctaUrl)}"`);
  });

  test.each([
    { replyTo: "support@example.com", footerKey: "Common.footerTextWithReplyTo" },
    { replyTo: undefined, footerKey: "Common.footerText" },
  ] as const)("matches the footer to the Reply-To header ($footerKey)", async ({ replyTo, footerKey }) => {
    getCloudflareContextMock.mockResolvedValue({ env: { EMAIL_REPLY_TO: replyTo } });
    const t = await getTranslator({ locale: DEFAULT_LOCALE, namespace: "Emails" });
    const renderedEmail = await renderTransactionalEmail({
      to: "user@example.com",
      template: EMAIL_TEMPLATE_TYPES.EMAIL_VERIFICATION,
      locale: DEFAULT_LOCALE,
      data: { verificationToken: "verify-token", username: "Ana" },
    });

    expect(renderedEmail.text?.endsWith(t(footerKey, { siteDomain: SITE_DOMAIN }))).toBe(true);
  });

  test("registers an email message catalog for every configured locale", async () => {
    expect(Object.keys(CATALOG_LOADERS).sort()).toEqual([...LOCALES].sort());

    for (const locale of LOCALES) {
      expect(await loadCatalog(locale)).toHaveProperty("Emails");
    }
  });

  test("escapes user-controlled team invitation content in HTML", async () => {
    const renderedEmail = await renderTransactionalEmail({
      to: "invitee@example.com",
      template: EMAIL_TEMPLATE_TYPES.TEAM_INVITATION,
      locale: "en",
      data: {
        invitationToken: "invite-token",
        inviterName: "<script>alert('x')</script>",
        teamName: "A&B \"Team\"",
      },
    });

    expect(renderedEmail.html).toContain("&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;");
    expect(renderedEmail.html).toContain("A&amp;B &quot;Team&quot;");
    expect(renderedEmail.html).not.toContain("<script>alert");
    expect(renderedEmail.text).toContain("<script>alert('x')</script>");
    expect(renderedEmail.text).toContain("/team-invite?token=invite-token");
  });

  // Every template shares one builder, so the mark either reaches every inbox or none.
  // The dimensions are asserted because Outlook lays the message out before the image arrives.
  test.each(LOGO_HEADER_PAYLOADS)("puts the rasterized logo in the $template header", async (payload) => {
    const renderedEmail = await renderTransactionalEmail(payload);

    // One URL for every recipient — the `?v=` stamp only moves when `pnpm logo:generate` runs.
    expect(renderedEmail.html).toContain(
      `src="${SITE_URL}${EMAIL_LOGO.pathname}?v=${LOGO_VERSION}"`,
    );
    // Alt text stays the product name in every locale — it is all a blocked-image reader gets.
    expect(renderedEmail.html).toContain(`alt="${SITE_NAME}"`);
    expect(renderedEmail.html).toContain(
      `width="${EMAIL_LOGO.width}" height="${EMAIL_LOGO.height}"`,
    );
    // A hosted PNG, never SVG or a data URI: clients strip both.
    expect(renderedEmail.html).not.toContain("data:image");
  });

  // The owner acts on the team billing page, in the owner's own language.
  describe.each(LOCALES)("payment notices in %s", (locale) => {
    test.each(PAYMENT_STATUS_EMAIL_TEMPLATES)("%s links to the team billing page and names the team", async (template) => {
      const renderedEmail = await renderTransactionalEmail({
        to: "owner@example.com",
        template,
        locale,
        data: { username: "Ana", teamName: "A&B Team", teamSlug: "acme" },
      });

      expect(renderedEmail.text).toContain(absoluteLocalizedUrl({ pathname: `${TEAMS_DASHBOARD_PATH}/acme/billing`, locale }));
      expect(renderedEmail.subject).toContain("A&B Team");
      expect(renderedEmail.html).toContain(escapeHtml("A&B Team"));
      expect(renderedEmail.html).not.toContain("A&B Team");
    });
  });

  describe.each(LOCALES)("EU order confirmation in %s", (locale) => {
    const data = {
      username: "Ana",
      teamName: "A&B Team",
      teamSlug: "acme",
      planName: "Pro",
      startedAt: "2026-03-01T09:30:00.000Z",
    };
    const windowEndsAt = "2026-03-16T01:00:00.000Z";

    test("states the plan, the team, the start, and the last day to withdraw", async () => {
      const renderedEmail = await renderTransactionalEmail({
        to: "owner@example.com",
        template: EMAIL_TEMPLATE_TYPES.ORDER_CONFIRMATION,
        locale,
        data: { ...data, withdrawal: { windowEndsAt, consent: null } },
      });
      const t = await getTranslator({ locale, namespace: "Emails" });

      expect(renderedEmail.subject).toContain(data.planName);
      expect(renderedEmail.subject).toContain(data.teamName);
      expect(renderedEmail.text).toContain(formatLongDateTime({ date: data.startedAt, locale }));
      expect(renderedEmail.text).toContain(formatLongDateTime({ date: windowEndsAt, locale }));
      expect(renderedEmail.text).toContain(timeZoneName(locale));
      expect(renderedEmail.text).toContain(t("OrderConfirmation.consentNotGiven"));
      expect(renderedEmail.html).not.toContain("A&B Team");
    });

    test("quotes the consent in the words the buyer saw, with its time", async () => {
      const consent = { at: "2026-03-01T09:29:00.000Z", text: "Start <now>" };
      const renderedEmail = await renderTransactionalEmail({
        to: "owner@example.com",
        template: EMAIL_TEMPLATE_TYPES.ORDER_CONFIRMATION,
        locale,
        data: { ...data, withdrawal: { windowEndsAt, consent } },
      });

      expect(renderedEmail.text).toContain(consent.text);
      expect(renderedEmail.text).toContain(formatLongDateTime({ date: consent.at, locale }));
      expect(renderedEmail.html).toContain(escapeHtml(consent.text));
    });

    // A business or a customer outside the EU/EEA has no right of withdrawal.
    test("without the withdrawal part it is a plain order confirmation", async () => {
      const renderedEmail = await renderTransactionalEmail({
        to: "owner@example.com",
        template: EMAIL_TEMPLATE_TYPES.ORDER_CONFIRMATION,
        locale,
        data: { ...data, withdrawal: null },
      });
      const t = await getTranslator({ locale, namespace: "Emails" });

      expect(renderedEmail.text).toContain(formatLongDateTime({ date: data.startedAt, locale }));
      expect(renderedEmail.text).not.toContain(formatLongDateTime({ date: windowEndsAt, locale }));
      expect(renderedEmail.text).not.toContain(t("OrderConfirmation.consentNotGiven"));
      expect(renderedEmail.html).not.toContain("<blockquote");
    });
  });

  describe.each(LOCALES)("EU withdrawal receipt in %s", (locale) => {
    const data = {
      name: "Ana García",
      teamName: "Acme",
      planName: "Pro",
      startedAt: "2026-03-01T09:30:00.000Z",
      withdrawnAt: "2026-03-04T15:45:00.000Z",
    };

    test.each(WITHDRAWAL_REFUND_KINDS)("states the %s refund and every detail on its own line", async (kind) => {
      const refund = { kind, amount: kind === "none" ? 0 : 1234, currency: "eur" };
      const renderedEmail = await renderTransactionalEmail({
        to: "ana@example.com",
        template: EMAIL_TEMPLATE_TYPES.WITHDRAWAL_RECEIPT,
        locale,
        data: { ...data, refund },
      });
      const lines = renderedEmail.text?.split("\n") ?? [];
      const detailLines = [data.name, "ana@example.com", formatLongDateTime({ date: data.startedAt, locale })]
        .map((value) => lines.find((line) => line.includes(value)));

      expect(new Set(detailLines).size).toBe(3);
      expect(detailLines).not.toContain(undefined);
      expect(renderedEmail.text).toContain(formatLongDateTime({ date: data.withdrawnAt, locale }));
      expect(renderedEmail.text).toContain(timeZoneName(locale));
      expect(renderedEmail.html).toContain("white-space:pre-line");
      if (kind === "none") {
        expect(renderedEmail.text).not.toContain(formatPrice({ amount: refund.amount, currency: refund.currency, locale }));
      } else {
        expect(renderedEmail.text).toContain(formatPrice({ amount: refund.amount, currency: refund.currency, locale }));
        expect(renderedEmail.text).toContain(new Intl.NumberFormat(locale).format(REFUND_DEADLINE_DAYS));
      }
    });
  });

  // Only the receipt's one-line fields keep their breaks; a staff-written reason wraps as before.
  test("keeps the default wrapping of a details block in other emails", async () => {
    const renderedEmail = await renderTransactionalEmail({
      to: "user@example.com",
      template: EMAIL_TEMPLATE_TYPES.BAN_NOTICE,
      data: { username: "Ana", externalReason: "Line one\nLine two", subscriptionCancelled: false },
    });

    expect(renderedEmail.html).toContain("<blockquote");
    expect(renderedEmail.html).not.toContain("white-space:pre-line");
  });

  // Staff tooling is English only. The text is the push summary, and the link is the alert page.
  test("renders the admin alert email in English with the summary and an absolute alert link", async () => {
    const renderedEmail = await renderTransactionalEmail({
      to: "admin@example.com",
      template: EMAIL_TEMPLATE_TYPES.ADMIN_ALERT,
      data: { alertId: "aal_1", title: "Heartbeat missed", summary: "Error · Heartbeat missed · nightly&backup" },
    });
    const alertsUrl = absoluteLocalizedUrl({ pathname: selectAdminAlertPath("aal_1"), locale: DEFAULT_LOCALE });

    expect(renderedEmail.to).toBe("admin@example.com");
    expect(renderedEmail.subject).toContain("Heartbeat missed");
    expect(renderedEmail.html).toContain('<html lang="en">');
    expect(renderedEmail.html).toContain(escapeHtml("Error · Heartbeat missed · nightly&backup"));
    expect(renderedEmail.html).toContain(`href="${escapeHtml(alertsUrl)}"`);
    expect(alertsUrl.startsWith(SITE_URL)).toBe(true);
    expect(renderedEmail.text).toContain(alertsUrl);
  });

  // Stripe caps a metadata value at 500 characters, and the consent text is stored there verbatim.
  test.each(LOCALES)("keeps the %s immediate-start consent within the Stripe metadata limit", async (locale) => {
    const t = await getTranslator({ locale, namespace: "Client.Dashboard.Billing" });

    expect(t("immediateStartConsent", { days: WITHDRAWAL_PERIOD_DAYS }).length).toBeLessThanOrEqual(CONSENT_TEXT_MAX_LENGTH);
  });

  test("renders the password reset email in Spanish when the payload locale is es", async () => {
    const renderedEmail = await renderTransactionalEmail({
      to: "user@example.com",
      template: EMAIL_TEMPLATE_TYPES.PASSWORD_RESET,
      locale: "es",
      data: {
        resetToken: "reset-token",
        username: "Ana",
      },
    });

    expect(renderedEmail.html).toContain('<html lang="es">');
    expect(renderedEmail.html).toContain("Restablece tu contraseña");
    expect(renderedEmail.html).toContain("Hola Ana,");
    expect(renderedEmail.subject).toContain("Restablece tu contraseña");
    expect(renderedEmail.html).not.toContain("Reset your");
    expect(renderedEmail.html).toContain("/es/reset-password?token=");
  });

  test("renders the password reset email in English when the payload locale is en", async () => {
    const renderedEmail = await renderTransactionalEmail({
      to: "user@example.com",
      template: EMAIL_TEMPLATE_TYPES.PASSWORD_RESET,
      locale: "en",
      data: {
        resetToken: "reset-token",
        username: "Ana",
      },
    });

    expect(renderedEmail.html).toContain('<html lang="en">');
    expect(renderedEmail.html).toContain("Reset your");
    expect(renderedEmail.html).toContain("Hi Ana,");
    expect(renderedEmail.subject).toContain("Reset your password");
    expect(renderedEmail.html).toContain("/reset-password?token=");
    expect(renderedEmail.html).not.toContain("/en/reset-password?token=");
  });

  test("falls back to the default locale for an unknown payload locale", async () => {
    const defaultLocaleEmail = await renderTransactionalEmail({
      to: "user@example.com",
      template: EMAIL_TEMPLATE_TYPES.PASSWORD_RESET,
      locale: DEFAULT_LOCALE,
      data: {
        resetToken: "reset-token",
        username: "Ana",
      },
    });
    const renderedEmail = await renderTransactionalEmail({
      to: "user@example.com",
      template: EMAIL_TEMPLATE_TYPES.PASSWORD_RESET,
      // @ts-expect-error - intentionally testing an unsupported locale value
      locale: "xx",
      data: {
        resetToken: "reset-token",
        username: "Ana",
      },
    });

    expect(renderedEmail).toEqual(defaultLocaleEmail);
  });

  test("sends transactional emails with configured sender metadata", async () => {
    const send = vi.fn(async () => undefined);
    getCloudflareContextMock.mockResolvedValue({
      env: {
        EMAIL: { send },
        EMAIL_FROM: "noreply@example.com",
        EMAIL_FROM_NAME: "Example App",
        EMAIL_REPLY_TO: "support@example.com",
      },
    });

    await sendTransactionalEmailNow({
      to: "user@example.com",
      subject: "Welcome",
      html: "<p>Welcome</p>",
      text: "Welcome",
      type: EMAIL_TEMPLATE_TYPES.EMAIL_VERIFICATION,
    });

    expect(send).toHaveBeenCalledWith({
      to: "user@example.com",
      from: {
        email: "noreply@example.com",
        name: "Example App",
      },
      subject: "Welcome",
      html: "<p>Welcome</p>",
      text: "Welcome",
      replyTo: "support@example.com",
      headers: {
        "X-Transactional-Email-Type": EMAIL_TEMPLATE_TYPES.EMAIL_VERIFICATION,
      },
    });
  });

  test("throws when the Cloudflare Email binding is missing", async () => {
    getCloudflareContextMock.mockResolvedValue({
      env: {
        EMAIL_FROM: "noreply@example.com",
      },
    });

    await expect(sendTransactionalEmailNow({
      to: "user@example.com",
      subject: "Welcome",
      html: "<p>Welcome</p>",
      text: "Welcome",
      type: EMAIL_TEMPLATE_TYPES.EMAIL_VERIFICATION,
    })).rejects.toThrow("Cloudflare Email Service binding EMAIL is not configured.");
  });
});

describe("email job idempotency", () => {
  const orderPayload = LOGO_HEADER_PAYLOADS.find((payload) => payload.template === EMAIL_TEMPLATE_TYPES.ORDER_CONFIRMATION);
  if (!orderPayload) {
    throw new Error("The fixture list has no order confirmation");
  }
  const dedupeKey = "order-confirmation:sub_1:hash";

  function mockEnv({
    marker,
    readFails = false,
    sendFails = false,
  }: {
    marker: string | null;
    readFails?: boolean;
    sendFails?: boolean;
  }) {
    const env = {
      EMAIL: {
        send: vi.fn(async () => {
          if (sendFails) {
            throw Object.assign(new Error("send failed for owner@example.com"), { code: "E_RATE_LIMIT_EXCEEDED" });
          }
        }),
      },
      EMAIL_FROM: "noreply@example.com",
      KV_STORE: {
        get: vi.fn(async () => {
          if (readFails) {
            throw new Error("KV GET failed: 500");
          }
          return marker;
        }),
        put: vi.fn(async () => undefined),
      },
    };
    getCloudflareContextMock.mockResolvedValue({ env });

    return env;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    spanAttributes.clear();
  });

  test("a found marker skips, and a failed read still sends", () => {
    expect(selectEmailSendOutcome(EMAIL_SENT_MARKER.FOUND)).toBe(EMAIL_SEND_OUTCOMES.SKIPPED_ALREADY_SENT);
    expect(selectEmailSendOutcome(EMAIL_SENT_MARKER.READ_FAILED)).toBe(EMAIL_SEND_OUTCOMES.SENT_MARKER_READ_FAILED);
    expect(selectEmailSendOutcome(EMAIL_SENT_MARKER.MISSING)).toBe(EMAIL_SEND_OUTCOMES.SENT);
    expect(selectEmailSendOutcome(EMAIL_SENT_MARKER.NONE)).toBe(EMAIL_SEND_OUTCOMES.SENT);
  });

  test("sends a keyed email once, then writes the marker with a TTL", async () => {
    const env = mockEnv({ marker: null });

    await sendEmailJob({ payload: orderPayload, dedupeKey });

    expect(env.EMAIL.send).toHaveBeenCalledOnce();
    expect(env.KV_STORE.put).toHaveBeenCalledWith(
      expect.stringContaining(dedupeKey),
      expect.any(String),
      { expirationTtl: expect.any(Number) },
    );
    expect(spanAttributes.get(EMAIL_OUTCOME_ATTRIBUTE)).toBe(EMAIL_SEND_OUTCOMES.SENT);
  });

  test("skips a keyed email whose marker exists", async () => {
    const env = mockEnv({ marker: "1" });

    await sendEmailJob({ payload: orderPayload, dedupeKey });

    expect(env.EMAIL.send).not.toHaveBeenCalled();
    expect(env.KV_STORE.put).not.toHaveBeenCalled();
    expect(spanAttributes.get(EMAIL_OUTCOME_ATTRIBUTE)).toBe(EMAIL_SEND_OUTCOMES.SKIPPED_ALREADY_SENT);
  });

  test("sends and logs when the marker read fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const env = mockEnv({ marker: null, readFails: true });

    await sendEmailJob({ payload: orderPayload, dedupeKey });

    expect(env.EMAIL.send).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("email_sent_marker_read_failed"));
    expect(spanAttributes.get(EMAIL_OUTCOME_ATTRIBUTE)).toBe(EMAIL_SEND_OUTCOMES.SENT_MARKER_READ_FAILED);
  });

  // The queue retries the throw, so the missing marker lets the retry send.
  test("a failed send sets upstream_error, logs no address, rethrows, and writes no marker", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const env = mockEnv({ marker: null, sendFails: true });

    await expect(sendEmailJob({ payload: orderPayload, dedupeKey })).rejects.toThrow();

    expect(env.KV_STORE.put).not.toHaveBeenCalled();
    expect(spanAttributes.get(EMAIL_OUTCOME_ATTRIBUTE)).toBe(EMAIL_SEND_OUTCOMES.UPSTREAM_ERROR);
    const line = String(log.mock.calls.at(-1)?.[0]);
    expect(JSON.parse(line)).toMatchObject({ provider: "cloudflare_email", operation: "send", providerCode: "E_RATE_LIMIT_EXCEEDED" });
    expect(line).not.toContain(orderPayload.to);
  });

  test("sends a job from no D1 row and touches no marker", async () => {
    const env = mockEnv({ marker: "1" });

    await sendEmailJob({ payload: orderPayload });

    expect(env.EMAIL.send).toHaveBeenCalledOnce();
    expect(env.KV_STORE.get).not.toHaveBeenCalled();
    expect(env.KV_STORE.put).not.toHaveBeenCalled();
  });
});

describe("admin alert email", () => {
  const recipients = [
    { userId: "usr_1", dedupeKey: "admin-alert:aal_1:100:usr_1" },
    { userId: "usr_2", dedupeKey: "admin-alert:aal_1:100:usr_2" },
  ];
  const text = { alertId: "aal_1", title: "Heartbeat missed", summary: "Error · Heartbeat missed · nightly-backup" };

  function mockEnv() {
    const env = {
      EMAIL: { send: vi.fn(async () => undefined) },
      EMAIL_FROM: "noreply@example.com",
      KV_STORE: { get: vi.fn(async () => null), put: vi.fn(async () => undefined) },
    };
    getCloudflareContextMock.mockResolvedValue({ env });

    return env;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    spanAttributes.clear();
    localMode.value = false;
  });

  test("queues the user id and the dedupe key of each recipient, never an address", async () => {
    await sendAdminAlertEmails({ recipients, ...text });

    expect(enqueueEmailSendsMock).toHaveBeenCalledExactlyOnceWith({
      emails: recipients.map(({ userId, dedupeKey }) => ({
        payload: { userId, template: EMAIL_TEMPLATE_TYPES.ADMIN_ALERT, data: text },
        dedupeKey,
      })),
    });
    expect(JSON.stringify(enqueueEmailSendsMock.mock.calls)).not.toContain("@");
  });

  // The one local-mode gate: the batch form logs each email that the recipient check lets through.
  test("in local mode logs the emails of current recipients and queues nothing", async () => {
    localMode.value = true;
    loadAlertEmailAddressMock.mockImplementation(async (userId) => (userId === "usr_1" ? "admin@example.com" : null));
    const log = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await sendAdminAlertEmails({ recipients, ...text });

    expect(enqueueEmailSendsMock).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledOnce();
    expect(String(log.mock.calls[0]?.[0])).toContain("To: admin@example.com");
  });

  test("the email job reads the address at send time", async () => {
    const env = mockEnv();
    loadAlertEmailAddressMock.mockResolvedValue("admin@example.com");

    await sendEmailJob({
      payload: { userId: "usr_1", template: EMAIL_TEMPLATE_TYPES.ADMIN_ALERT, data: text },
      dedupeKey: "admin-alert:aal_1:100:usr_1",
    });

    expect(loadAlertEmailAddressMock).toHaveBeenCalledWith("usr_1");
    expect(env.EMAIL.send).toHaveBeenCalledWith(expect.objectContaining({ to: "admin@example.com" }));
    expect(env.KV_STORE.put).toHaveBeenCalledOnce();
  });

  // A demotion, a ban, or an opt-out between the enqueue and the send.
  test("the email job sends nothing to a user who no longer gets the email", async () => {
    const env = mockEnv();
    loadAlertEmailAddressMock.mockResolvedValue(null);

    await sendEmailJob({
      payload: { userId: "usr_1", template: EMAIL_TEMPLATE_TYPES.ADMIN_ALERT, data: text },
      dedupeKey: "admin-alert:aal_1:100:usr_1",
    });

    expect(env.EMAIL.send).not.toHaveBeenCalled();
    expect(env.KV_STORE.put).not.toHaveBeenCalled();
    expect(spanAttributes.get(EMAIL_OUTCOME_ATTRIBUTE)).toBe("skipped_not_recipient");
  });

  test("a retry of the push job does not send the email twice", async () => {
    const env = mockEnv();
    env.KV_STORE.get.mockResolvedValue("1" as never);
    loadAlertEmailAddressMock.mockResolvedValue("admin@example.com");

    await sendEmailJob({
      payload: { userId: "usr_1", template: EMAIL_TEMPLATE_TYPES.ADMIN_ALERT, data: text },
      dedupeKey: "admin-alert:aal_1:100:usr_1",
    });

    expect(env.EMAIL.send).not.toHaveBeenCalled();
    expect(spanAttributes.get(EMAIL_OUTCOME_ATTRIBUTE)).toBe(EMAIL_SEND_OUTCOMES.SKIPPED_ALREADY_SENT);
  });
});

describe("admin alert comment email", () => {
  const summary = "Ana mentioned you on Heartbeat missed";
  const recipients = [{ userId: "usr_1", dedupeKey: "admin-alert-comment:aac_1:100:usr_1", summary }];

  afterEach(() => {
    vi.clearAllMocks();
    spanAttributes.clear();
  });

  test("queues the user id, the alert id, and the line, never an address or comment text", async () => {
    await sendAdminAlertCommentEmails({ alertId: "aal_1", recipients });

    expect(enqueueEmailSendsMock).toHaveBeenCalledExactlyOnceWith({
      emails: [{
        payload: { userId: "usr_1", template: EMAIL_TEMPLATE_TYPES.ADMIN_ALERT_COMMENT, data: { alertId: "aal_1", summary } },
        dedupeKey: recipients[0]?.dedupeKey,
      }],
    });
  });

  test("queues nothing for no recipients", async () => {
    await sendAdminAlertCommentEmails({ alertId: "aal_1", recipients: [] });

    expect(enqueueEmailSendsMock).not.toHaveBeenCalled();
  });

  test("renders in English with the line and an absolute link to the alert page", async () => {
    const renderedEmail = await renderTransactionalEmail({
      to: "admin@example.com",
      template: EMAIL_TEMPLATE_TYPES.ADMIN_ALERT_COMMENT,
      data: { alertId: "aal_1", summary: "Ana & Bo commented on Heartbeat missed" },
    });
    const alertUrl = absoluteLocalizedUrl({ pathname: selectAdminAlertPath("aal_1"), locale: DEFAULT_LOCALE });

    expect(renderedEmail.subject).toContain("Heartbeat missed");
    expect(renderedEmail.html).toContain('<html lang="en">');
    expect(renderedEmail.html).toContain(escapeHtml("Ana & Bo commented on Heartbeat missed"));
    expect(renderedEmail.html).toContain(`href="${escapeHtml(alertUrl)}"`);
    expect(renderedEmail.text).toContain(alertUrl);
  });

  // The comment switch, not the error switch, decides at send time.
  test("the email job reads the comment opt-in at send time", async () => {
    const env = {
      EMAIL: { send: vi.fn(async () => undefined) },
      EMAIL_FROM: "noreply@example.com",
      KV_STORE: { get: vi.fn(async () => null), put: vi.fn(async () => undefined) },
    };
    getCloudflareContextMock.mockResolvedValue({ env });
    loadCommentEmailAddressMock.mockResolvedValueOnce(null);

    await sendEmailJob({
      payload: { userId: "usr_1", template: EMAIL_TEMPLATE_TYPES.ADMIN_ALERT_COMMENT, data: { alertId: "aal_1", summary } },
      dedupeKey: recipients[0]?.dedupeKey,
    });

    expect(loadCommentEmailAddressMock).toHaveBeenCalledWith("usr_1");
    expect(loadAlertEmailAddressMock).not.toHaveBeenCalled();
    expect(env.EMAIL.send).not.toHaveBeenCalled();
    expect(spanAttributes.get(EMAIL_OUTCOME_ATTRIBUTE)).toBe("skipped_not_recipient");
  });
});

/** The zone name the long date format prints, so the email names the zone of every time it states. */
function timeZoneName(locale: string): string {
  return new Intl.DateTimeFormat(locale, { timeZone: DEFAULT_TIME_ZONE, timeZoneName: "short" })
    .formatToParts(new Date())
    .find((part) => part.type === "timeZoneName")?.value ?? "";
}

/** The button URL each template must carry, built from the payload so a fork's copy does not matter. */
function expectedCtaUrl(payload: (typeof LOGO_HEADER_PAYLOADS)[number]): string {
  const { locale } = payload;
  switch (payload.template) {
    case EMAIL_TEMPLATE_TYPES.PASSWORD_RESET:
      return `${absoluteLocalizedUrl({ pathname: "/reset-password", locale })}?token=${payload.data.resetToken}`;
    case EMAIL_TEMPLATE_TYPES.EMAIL_VERIFICATION:
      return `${absoluteLocalizedUrl({ pathname: "/verify-email", locale })}?token=${payload.data.verificationToken}`;
    case EMAIL_TEMPLATE_TYPES.TEAM_INVITATION:
      return `${absoluteLocalizedUrl({ pathname: "/team-invite", locale })}?token=${payload.data.invitationToken}`;
    case EMAIL_TEMPLATE_TYPES.PAYMENT_PAST_DUE:
    case EMAIL_TEMPLATE_TYPES.PAYMENT_UNPAID:
    case EMAIL_TEMPLATE_TYPES.ORDER_CONFIRMATION:
      return absoluteLocalizedUrl({ pathname: `${TEAMS_DASHBOARD_PATH}/${payload.data.teamSlug}/billing`, locale });
    case EMAIL_TEMPLATE_TYPES.WITHDRAWAL_RECEIPT:
      throw new Error("The withdrawal receipt has no button");
  }
}
