import "server-only";

import {
  EMAIL_VERIFICATION_TOKEN_EXPIRATION_SECONDS,
  PASSWORD_RESET_TOKEN_EXPIRATION_SECONDS,
  SITE_DOMAIN,
  SITE_NAME,
  TEAM_INVITATION_EXPIRY_DAYS,
  TEAMS_DASHBOARD_PATH,
} from "@/constants";
import { REFUND_DEADLINE_DAYS, type WithdrawalRefundKind } from "@/constants/eu-withdrawal";
import { EMAIL_LOGO_IMAGE } from "@/constants/logo-url";
import { DEFAULT_LOCALE, isKnownLocale, type Locale } from "@/i18n/config";
import { getTranslator } from "@/i18n/translator";
import { selectAdminAlertUrl } from "@/lib/admin-alerts/alert-links";
import { getCloudflareContext } from "@/utils/cloudflare-context";
import { escapeHtml } from "@/utils/escape-html";
import { absoluteLocalizedUrl } from "@/utils/i18n-urls";
import { formatLongDateTime } from "@/utils/format-date";
import { formatPrice } from "@/utils/format-price";
import {
  createScheduledQueueMessage,
  EMAIL_TEMPLATE_TYPES,
  SCHEDULED_JOB_TYPES,
  type EmailSendJobPayload,
  type PaymentStatusEmailTemplate,
} from "@/lib/scheduler/jobs";
import { enqueueEmailSends, type QueuedEmailSend } from "@/lib/scheduler/enqueue";
import { persistScheduledJob, sendPersistedJob } from "@/lib/scheduler/scheduler";
import {
  EMAIL_SEND_OUTCOMES,
  EMAIL_SENT_MARKER,
  readEmailSentMarker,
  selectEmailSendOutcome,
  writeEmailSentMarker,
} from "@/utils/email-sent-marker";
import { withSpan } from "@/utils/trace";
import { isLocalMode } from "./is-local";

const EMAIL_SEND_SPAN_NAME = "app.email.send";
const EMAIL_OUTCOME_ATTRIBUTE = "app.email.outcome";
// The outcome of a queued email whose recipient no longer gets it (the admin alert email).
const SKIPPED_NOT_RECIPIENT_OUTCOME = "skipped_not_recipient";

// The ban and unban notices are English only, an exception to the catalog rule. Staff type the
// reason in English, and a half-translated email reads badly. The admin alert email is English
// because the admin panel is English-only staff tooling. A literal: a fork can change DEFAULT_LOCALE.
const ENGLISH_EMAIL_LOCALE = "en";

// Say "contact support", not "reply to this email": the reply-to header exists only when
// EMAIL_REPLY_TO is set.
const BAN_NOTICE_COPY = {
  title: `Your ${SITE_NAME} account has been suspended`,
  intro:
    `Your ${SITE_NAME} account has been suspended. You can't sign in, and your API keys and ` +
    "connected apps have been revoked.",
  subscriptionCancelled: "Active subscriptions on teams you own have been cancelled.",
  secondary: `If you believe this is a mistake, contact ${SITE_DOMAIN} support.`,
  footer: `This is an automated message from ${SITE_DOMAIN}.`,
} as const;

const UNBAN_NOTICE_COPY = {
  title: `Your ${SITE_NAME} account has been restored`,
  intro: `Your ${SITE_NAME} account has been restored. You can sign in again.`,
  // Tell the user what did not come back, so broken integrations and the free plan are no surprise.
  notRestored: "Your API keys and connected apps were revoked and need to be set up again.",
  subscriptionCancelled:
    "Paid subscriptions on teams you own were cancelled. Subscribe again to get them back.",
  secondary: `If you have any questions, contact ${SITE_DOMAIN} support.`,
  footer: `This is an automated message from ${SITE_DOMAIN}.`,
} as const;

const ADMIN_ALERT_EMAIL_COPY = {
  greeting: "Hello,",
  intro: "An admin alert needs your attention:",
  buttonLabel: "Open the alert",
  fallbackText: "If the button does not work, copy this link into your browser:",
  secondary: "You get this email because you turned on error emails in the notification settings of the admin panel.",
  footer: `This is an automated message from ${SITE_DOMAIN}.`,
} as const;

// No comment text: the email names the author and the alert only. The admin reads it on the page.
const ADMIN_ALERT_COMMENT_EMAIL_COPY = {
  greeting: "Hello,",
  intro: "There is a new comment on an admin alert:",
  buttonLabel: "Open the alert",
  fallbackText: ADMIN_ALERT_EMAIL_COPY.fallbackText,
  secondary:
    "You get this email because you turned on comment emails in the notification settings of the admin panel.",
  footer: ADMIN_ALERT_EMAIL_COPY.footer,
} as const;

// A Record, not a ternary: a new payment template fails typecheck until it names its catalog copy.
const PAYMENT_STATUS_EMAIL_COPY = {
  [EMAIL_TEMPLATE_TYPES.PAYMENT_PAST_DUE]: "PaymentPastDue",
  [EMAIL_TEMPLATE_TYPES.PAYMENT_UNPAID]: "PaymentUnpaid",
} as const satisfies Record<PaymentStatusEmailTemplate, string>;

// The queue consumer has no request context (no cookies/headers), so it takes `getTranslator`,
// which needs none.
async function getEmailTranslator(locale: string) {
  // Resolve against the full catalog, not ENABLED_LOCALES: email language follows
  // the recipient's stored preference and is decoupled from public-route i18n, so a
  // localized message catalog is used even when locale-prefixed routing is disabled.
  const resolvedLocale: Locale = isKnownLocale(locale) ? locale : DEFAULT_LOCALE;

  return {
    locale: resolvedLocale,
    t: await getTranslator({ locale: resolvedLocale, namespace: "Emails" }),
  };
}

// Avoid Pick<> from SendEmail.send() params: EmailDestinations is a to|cc|bcc
// union, so Pick makes `to` optional and breaks EmailMessageBuilder assignment.
type TransactionalEmailOptions = {
  to: string;
  subject: string;
  html?: string;
  text?: string;
  type: EmailSendJobPayload["template"];
};

interface EmailTemplate {
  html: string;
  text: string;
}

async function getEmailEnv() {
  const { env } = await getCloudflareContext();

  return {
    emailFrom: env.EMAIL_FROM,
    emailFromName: env.EMAIL_FROM_NAME,
    emailReplyTo: env.EMAIL_REPLY_TO,
  };
}

// "Do not reply" is only true without EMAIL_REPLY_TO: `sendTransactionalEmailNow` sets the
// Reply-To header from the same value, so the footer and the header always agree.
async function getCommonFooterText(t: Awaited<ReturnType<typeof getEmailTranslator>>["t"]) {
  const { emailReplyTo } = await getEmailEnv();

  return emailReplyTo
    ? t("Common.footerTextWithReplyTo", { siteDomain: SITE_DOMAIN })
    : t("Common.footerText", { siteDomain: SITE_DOMAIN });
}

export async function sendTransactionalEmailNow({
  to,
  subject,
  html,
  text,
  type,
}: TransactionalEmailOptions) {
  const { env } = await getCloudflareContext();
  const { emailFrom, emailFromName, emailReplyTo } = await getEmailEnv();

  if (!env.EMAIL) {
    throw new Error("Cloudflare Email Service binding EMAIL is not configured.");
  }

  if (!emailFrom) {
    throw new Error("EMAIL_FROM is not configured.");
  }

  const message: EmailMessageBuilder = {
    to,
    from: emailFromName
      ? {
          email: emailFrom,
          name: emailFromName,
        }
      : emailFrom,
    subject,
    html,
    text,
    headers: {
      "X-Transactional-Email-Type": type,
    },
  };

  if (emailReplyTo) {
    message.replyTo = emailReplyTo;
  }

  await env.EMAIL.send(message);
}

// Local delivery for every transactional email. The EMAIL binding is `remote: true`, so a queued
// message leaves the developer machine and reaches a real inbox — from `pnpm preview` too, which
// builds as production.
function logTransactionalEmail({ to, subject, text, html, type }: TransactionalEmailOptions): void {
  console.warn([
    `\n\n=== ${type} email - logged, not sent (local mode) ===`,
    `To: ${to}`,
    `Subject: ${subject}`,
    "",
    text ?? html ?? "",
    "=== end of email ===\n",
  ].join("\n"));
}

/**
 * Sends one email job from the queue. A message from a D1 job row carries the row's `dedupeKey`,
 * and a KV marker skips a second dispatch of that row. The marker is best-effort dedupe, no claim.
 */
export async function sendEmailJob({
  payload,
  dedupeKey,
}: {
  payload: EmailSendJobPayload;
  dedupeKey?: string;
}): Promise<void> {
  await withSpan({
    name: EMAIL_SEND_SPAN_NAME,
    run: async (span) => {
      const outcome = selectEmailSendOutcome(dedupeKey ? await readEmailSentMarker(dedupeKey) : EMAIL_SENT_MARKER.NONE);
      if (outcome === EMAIL_SEND_OUTCOMES.SKIPPED_ALREADY_SENT) {
        span.setAttribute(EMAIL_OUTCOME_ATTRIBUTE, outcome);
        return;
      }

      const email = await renderQueuedEmail(payload);
      if (!email) {
        span.setAttribute(EMAIL_OUTCOME_ATTRIBUTE, SKIPPED_NOT_RECIPIENT_OUTCOME);
        return;
      }

      try {
        await sendTransactionalEmailNow(email);
      } catch (error) {
        span.setAttribute(EMAIL_OUTCOME_ATTRIBUTE, EMAIL_SEND_OUTCOMES.UPSTREAM_ERROR);
        // No provider text: it can name the recipient address.
        console.error(JSON.stringify({
          event: "email_send_failed",
          provider: "cloudflare_email",
          operation: "send",
          template: payload.template,
          providerCode: readErrorCode(error),
          errorName: error instanceof Error ? error.name : "unknown",
        }));
        throw error;
      }

      span.setAttribute(EMAIL_OUTCOME_ATTRIBUTE, outcome);
      if (dedupeKey) {
        await writeEmailSentMarker(dedupeKey);
      }
    },
  });
}

function readErrorCode(error: unknown): string | null {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : null;

  return typeof code === "string" ? code : null;
}

function queueTransactionalEmail(payload: EmailSendJobPayload): Promise<void> {
  return enqueueTransactionalEmail({ payload });
}

/**
 * `saved` sends a job row that a `save...Email` function wrote before: the row stays for the cron
 * when the send fails (`sendPersistedJob`). The normal path sends once.
 */
async function enqueueTransactionalEmail({
  payload,
  saved,
}: {
  payload: EmailSendJobPayload;
  saved?: Pick<SavedEmail, "dedupeKey" | "runAt">;
}): Promise<void> {
  if (await logInLocalMode([payload])) {
    return;
  }

  const { env } = await getCloudflareContext();
  if (saved) {
    await sendPersistedJob({
      queue: env.SCHEDULER_QUEUE,
      type: SCHEDULED_JOB_TYPES.EMAIL_SEND,
      dedupeKey: saved.dedupeKey,
      payload,
      runAt: saved.runAt,
    });

    return;
  }

  await env.SCHEDULER_QUEUE.send(createScheduledQueueMessage({
    type: SCHEDULED_JOB_TYPES.EMAIL_SEND,
    payload,
    runAt: new Date(),
  }));
}

/** The batch form of `enqueueTransactionalEmail`: one queue batch for many emails. */
async function enqueueTransactionalEmails({ emails }: { emails: readonly QueuedEmailSend[] }): Promise<void> {
  if (await logInLocalMode(emails.map(({ payload }) => payload))) {
    return;
  }

  await enqueueEmailSends({ emails });
}

// The one local-mode gate: every send passes it, so no template can miss it. A save without a
// send (`saveOrderConfirmationEmail`) checks local mode on its own.
async function logInLocalMode(payloads: readonly EmailSendJobPayload[]): Promise<boolean> {
  if (!isLocalMode) {
    return false;
  }

  for (const payload of payloads) {
    const email = await renderQueuedEmail(payload);

    if (email) {
      logTransactionalEmail(email);
    }
  }

  return true;
}

/**
 * Renders a queued email. The two admin emails hold a user id, so the address, the live admin role,
 * and the opt-in are read now. Null when that user no longer gets the email.
 */
async function renderQueuedEmail(payload: EmailSendJobPayload): Promise<TransactionalEmailOptions | null> {
  if (payload.template === EMAIL_TEMPLATE_TYPES.ADMIN_ALERT) {
    // Lazy: only the admin templates need the admin role graph, so the other emails do not load it.
    const { loadAlertEmailAddress } = await import("@/lib/push/alert-email-recipients");
    const to = await loadAlertEmailAddress(payload.userId);

    return to === null ? null : renderAdminAlertEmail({ to, template: payload.template, data: payload.data });
  }

  if (payload.template === EMAIL_TEMPLATE_TYPES.ADMIN_ALERT_COMMENT) {
    const { loadCommentEmailAddress } = await import("@/lib/push/alert-email-recipients");
    const to = await loadCommentEmailAddress(payload.userId);

    return to === null ? null : renderAdminAlertCommentEmail({ to, template: payload.template, data: payload.data });
  }

  return renderTransactionalEmail(payload);
}

/** Sends an email that a `save...Email` function saved. Never rejects on a queue or D1 failure. */
export async function sendSavedEmail({ dedupeKey, payload, runAt }: SavedEmail): Promise<void> {
  await enqueueTransactionalEmail({ payload, saved: { dedupeKey, runAt } });
}

/** The call to action, grouped so a notice with nothing to click can omit all three at once. */
interface EmailCallToAction {
  label: string;
  url: string;
  /** The "button not working?" line printed above the raw URL. */
  fallbackText: string;
}

function buildEmailTemplate({
  locale,
  title,
  greeting,
  intro,
  details,
  detailsKeepLineBreaks = false,
  cta,
  secondaryText,
  footerText,
}: {
  /** The `<html lang>` value. A fixed-language template passes its own literal, not the default. */
  locale: string;
  title: string;
  greeting: string;
  intro: string;
  /** An indented quoted block between the intro and the secondary text; omitted when absent. */
  details?: string;
  /** Shows each line of `details` on its own line in the HTML. Only for a block of one-line fields. */
  detailsKeepLineBreaks?: boolean;
  /** Omitted for a notice with no action — no button, no fallback line, no raw URL. */
  cta?: EmailCallToAction;
  /** Omitted when the email has nothing after the button, like the plain order confirmation. */
  secondaryText?: string;
  footerText: string;
}): EmailTemplate {
  const escapedTitle = escapeHtml(title);
  const escapedGreeting = escapeHtml(greeting);
  const escapedIntro = escapeHtml(intro);
  const escapedFooterText = escapeHtml(footerText);
  // The product name is the same in every locale, so the alt text needs no catalog row.
  const escapedSiteName = escapeHtml(SITE_NAME);

  // Escape every field here and in `optionalBlocksHtml`, so an admin-typed reason is safe in HTML.
  const { detailsHtml, ctaHtml, ctaFallbackHtml, secondaryHtml } = optionalBlocksHtml({
    details,
    detailsKeepLineBreaks,
    cta,
    secondaryText,
  });

  return {
    html: `<!DOCTYPE html>
<html lang="${locale}">
  <head>
    <meta charSet="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapedTitle}</title>
  </head>
  <body style="margin:0;padding:30px 16px;background-color:#f6f9fc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Ubuntu,sans-serif;color:#525f7f;">
    <div style="max-width:600px;margin:0 auto;background-color:#ffffff;border:1px solid #f0f0f0;border-radius:5px;box-shadow:0 5px 10px rgba(20,50,70,.2);padding:40px;">
      <div style="margin:0 0 24px;text-align:center;">
        <img src="${escapeHtml(EMAIL_LOGO_IMAGE.url)}" width="${EMAIL_LOGO_IMAGE.width}" height="${EMAIL_LOGO_IMAGE.height}" alt="${escapedSiteName}" style="display:inline-block;border:0;outline:none;text-decoration:none;" />
      </div>
      <h1 style="margin:0 0 30px;font-size:18px;line-height:1.5;text-align:center;color:#525f7f;">${escapedTitle}</h1>
      <p style="margin:0 0 16px;font-size:16px;line-height:24px;">${escapedGreeting}</p>
      <p style="margin:0 0 16px;font-size:16px;line-height:24px;">${escapedIntro}</p>
      ${detailsHtml}
      ${ctaHtml}
      ${secondaryHtml}
      ${ctaFallbackHtml}
    </div>
    <p style="margin:20px auto 0;max-width:600px;font-size:12px;line-height:16px;text-align:center;color:#8898aa;">${escapedFooterText}</p>
  </body>
</html>`,
    text: [
      title,
      "",
      greeting,
      "",
      intro,
      ...(details ? ["", details] : []),
      ...(cta ? ["", `${cta.label}: ${cta.url}`] : []),
      ...(secondaryText ? ["", secondaryText] : []),
      ...(cta ? ["", cta.fallbackText, cta.url] : []),
      "",
      footerText,
    ].join("\n"),
  };
}

// The blocks an email may omit. Each one is empty when its field is absent.
function optionalBlocksHtml({
  details,
  detailsKeepLineBreaks,
  cta,
  secondaryText,
}: {
  details?: string;
  detailsKeepLineBreaks: boolean;
  cta?: EmailCallToAction;
  secondaryText?: string;
}): { detailsHtml: string; ctaHtml: string; ctaFallbackHtml: string; secondaryHtml: string } {
  const detailsHtml = details
    ? `<blockquote style="margin:0 0 16px;padding:12px 16px;${detailsKeepLineBreaks ? "white-space:pre-line;" : ""}border-left:3px solid #e6ebf1;background-color:#f6f9fc;font-size:16px;line-height:24px;">${escapeHtml(details)}</blockquote>`
    : "";
  const ctaHtml = cta
    ? `<div style="margin:30px 0;text-align:center;">
        <a href="${escapeHtml(cta.url)}" style="display:inline-block;padding:13px 40px;border-radius:5px;background-color:#000000;color:#ffffff;font-size:16px;font-weight:700;text-decoration:none;">${escapeHtml(cta.label)}</a>
      </div>`
    : "";
  const ctaFallbackHtml = cta
    ? `<p style="margin:0 0 16px;font-size:16px;line-height:24px;">${escapeHtml(cta.fallbackText)}</p>
      <p style="margin:16px 0 30px;font-size:14px;line-height:22px;text-align:center;word-break:break-all;color:#556cd6;text-decoration:underline;">${escapeHtml(cta.url)}</p>`
    : "";
  const secondaryHtml = secondaryText
    ? `<p style="margin:0 0 16px;font-size:16px;line-height:24px;">${escapeHtml(secondaryText)}</p>`
    : "";

  return { detailsHtml, ctaHtml, ctaFallbackHtml, secondaryHtml };
}

export async function renderTransactionalEmail(
  payload: RenderableEmailPayload,
): Promise<TransactionalEmailOptions> {
  // Load the translator per case: the ban and unban notices are English and have no `locale`.
  switch (payload.template) {
    case EMAIL_TEMPLATE_TYPES.PASSWORD_RESET: {
      const { locale, t } = await getEmailTranslator(payload.locale);
      const resetUrl = `${absoluteLocalizedUrl({ pathname: "/reset-password", locale })}?token=${payload.data.resetToken}`;
      const emailTemplate = buildEmailTemplate({
        locale,
        title: t("PasswordReset.title", { siteDomain: SITE_DOMAIN }),
        greeting: t("Common.greeting", { username: payload.data.username }),
        intro: t("PasswordReset.intro", {
          siteDomain: SITE_DOMAIN,
          expirationHours: PASSWORD_RESET_TOKEN_EXPIRATION_SECONDS / 60 / 60,
        }),
        cta: {
          label: t("PasswordReset.buttonLabel"),
          url: resetUrl,
          fallbackText: t("Common.fallbackText"),
        },
        secondaryText: t("PasswordReset.secondaryText", { siteDomain: SITE_DOMAIN }),
        footerText: t("PasswordReset.footerText", { siteDomain: SITE_DOMAIN }),
      });

      return {
        to: payload.to,
        subject: t("PasswordReset.subject", { siteDomain: SITE_DOMAIN }),
        html: emailTemplate.html,
        text: emailTemplate.text,
        type: payload.template,
      };
    }
    case EMAIL_TEMPLATE_TYPES.EMAIL_VERIFICATION: {
      const { locale, t } = await getEmailTranslator(payload.locale);
      const verificationUrl = `${absoluteLocalizedUrl({ pathname: "/verify-email", locale })}?token=${payload.data.verificationToken}`;
      const expirationHours = EMAIL_VERIFICATION_TOKEN_EXPIRATION_SECONDS / 60 / 60;
      const emailTemplate = buildEmailTemplate({
        locale,
        title: t("EmailVerification.title", { siteDomain: SITE_DOMAIN }),
        greeting: t("Common.greeting", { username: payload.data.username }),
        intro: t("EmailVerification.intro", { siteDomain: SITE_DOMAIN }),
        cta: {
          label: t("EmailVerification.buttonLabel"),
          url: verificationUrl,
          fallbackText: t("Common.fallbackText"),
        },
        secondaryText: t("EmailVerification.secondaryText", {
          expirationHours,
          siteDomain: SITE_DOMAIN,
        }),
        footerText: await getCommonFooterText(t),
      });

      return {
        to: payload.to,
        subject: t("EmailVerification.subject", { siteDomain: SITE_DOMAIN }),
        html: emailTemplate.html,
        text: emailTemplate.text,
        type: payload.template,
      };
    }
    case EMAIL_TEMPLATE_TYPES.TEAM_INVITATION: {
      const { locale, t } = await getEmailTranslator(payload.locale);
      const inviteUrl = `${absoluteLocalizedUrl({ pathname: "/team-invite", locale })}?token=${payload.data.invitationToken}`;
      const emailTemplate = buildEmailTemplate({
        locale,
        title: t("TeamInvitation.title", { siteDomain: SITE_DOMAIN }),
        greeting: t("TeamInvitation.greeting"),
        intro: t("TeamInvitation.intro", {
          inviterName: payload.data.inviterName,
          teamName: payload.data.teamName,
          siteDomain: SITE_DOMAIN,
        }),
        cta: {
          label: t("TeamInvitation.buttonLabel"),
          url: inviteUrl,
          fallbackText: t("Common.fallbackText"),
        },
        secondaryText: t("TeamInvitation.secondaryText", {
          recipientEmail: payload.to,
          expirationDays: TEAM_INVITATION_EXPIRY_DAYS,
        }),
        footerText: await getCommonFooterText(t),
      });

      return {
        to: payload.to,
        subject: t("TeamInvitation.subject", {
          inviterName: payload.data.inviterName,
          teamName: payload.data.teamName,
          siteDomain: SITE_DOMAIN,
        }),
        html: emailTemplate.html,
        text: emailTemplate.text,
        type: payload.template,
      };
    }
    case EMAIL_TEMPLATE_TYPES.BAN_NOTICE: {
      // No `cta`: a suspended account has nothing to click.
      const emailTemplate = buildEmailTemplate({
        locale: ENGLISH_EMAIL_LOCALE,
        title: BAN_NOTICE_COPY.title,
        greeting: `Hi ${payload.data.username},`,
        intro: payload.data.subscriptionCancelled
          ? `${BAN_NOTICE_COPY.intro} ${BAN_NOTICE_COPY.subscriptionCancelled}`
          : BAN_NOTICE_COPY.intro,
        details: payload.data.externalReason
          ? `Reason: ${payload.data.externalReason}`
          : undefined,
        secondaryText: BAN_NOTICE_COPY.secondary,
        footerText: BAN_NOTICE_COPY.footer,
      });

      return {
        to: payload.to,
        subject: BAN_NOTICE_COPY.title,
        html: emailTemplate.html,
        text: emailTemplate.text,
        type: payload.template,
      };
    }
    case EMAIL_TEMPLATE_TYPES.UNBAN_NOTICE: {
      const notRestored = payload.data.cancelledSubscriptionCount > 0
        ? `${UNBAN_NOTICE_COPY.notRestored} ${UNBAN_NOTICE_COPY.subscriptionCancelled}`
        : UNBAN_NOTICE_COPY.notRestored;

      const emailTemplate = buildEmailTemplate({
        locale: ENGLISH_EMAIL_LOCALE,
        title: UNBAN_NOTICE_COPY.title,
        greeting: `Hi ${payload.data.username},`,
        intro: payload.data.externalReason
          ? `${UNBAN_NOTICE_COPY.intro} ${payload.data.externalReason}`
          : UNBAN_NOTICE_COPY.intro,
        details: notRestored,
        secondaryText: UNBAN_NOTICE_COPY.secondary,
        footerText: UNBAN_NOTICE_COPY.footer,
      });

      return {
        to: payload.to,
        subject: UNBAN_NOTICE_COPY.title,
        html: emailTemplate.html,
        text: emailTemplate.text,
        type: payload.template,
      };
    }
    case EMAIL_TEMPLATE_TYPES.PAYMENT_PAST_DUE:
    case EMAIL_TEMPLATE_TYPES.PAYMENT_UNPAID:
      return renderPaymentStatusEmail(payload);
    case EMAIL_TEMPLATE_TYPES.ORDER_CONFIRMATION:
      return renderOrderConfirmationEmail(payload);
    case EMAIL_TEMPLATE_TYPES.WITHDRAWAL_RECEIPT:
      return renderWithdrawalReceiptEmail(payload);
    case EMAIL_TEMPLATE_TYPES.ADMIN_ALERT:
      // A queued admin alert email holds a user id. `renderQueuedEmail` checks it and adds the address.
      if (!("to" in payload)) {
        throw new Error("Render a queued admin alert email with renderQueuedEmail");
      }
      return renderAdminAlertEmail(payload);
    case EMAIL_TEMPLATE_TYPES.ADMIN_ALERT_COMMENT:
      if (!("to" in payload)) {
        throw new Error("Render a queued admin alert comment email with renderQueuedEmail");
      }
      return renderAdminAlertCommentEmail(payload);
  }
}

/** The data is the push summary only: the severity, the kind title, and one short code. */
function renderAdminAlertEmail(payload: AdminAlertEmail): TransactionalEmailOptions {
  const alertUrl = selectAdminAlertUrl(payload.data.alertId);
  const subject = `[${SITE_NAME}] ${payload.data.title}`;
  const emailTemplate = buildEmailTemplate({
    locale: ENGLISH_EMAIL_LOCALE,
    title: payload.data.title,
    greeting: ADMIN_ALERT_EMAIL_COPY.greeting,
    intro: ADMIN_ALERT_EMAIL_COPY.intro,
    details: payload.data.summary,
    cta: {
      label: ADMIN_ALERT_EMAIL_COPY.buttonLabel,
      url: alertUrl,
      fallbackText: ADMIN_ALERT_EMAIL_COPY.fallbackText,
    },
    secondaryText: ADMIN_ALERT_EMAIL_COPY.secondary,
    footerText: ADMIN_ALERT_EMAIL_COPY.footer,
  });

  return {
    to: payload.to,
    subject,
    html: emailTemplate.html,
    text: emailTemplate.text,
    type: payload.template,
  };
}

/** The data is one line: the author and the alert title. The link is the page of the alert. */
function renderAdminAlertCommentEmail(payload: AdminAlertCommentEmail): TransactionalEmailOptions {
  const emailTemplate = buildEmailTemplate({
    locale: ENGLISH_EMAIL_LOCALE,
    title: payload.data.summary,
    greeting: ADMIN_ALERT_COMMENT_EMAIL_COPY.greeting,
    intro: ADMIN_ALERT_COMMENT_EMAIL_COPY.intro,
    details: payload.data.summary,
    cta: {
      label: ADMIN_ALERT_COMMENT_EMAIL_COPY.buttonLabel,
      url: selectAdminAlertUrl(payload.data.alertId),
      fallbackText: ADMIN_ALERT_COMMENT_EMAIL_COPY.fallbackText,
    },
    secondaryText: ADMIN_ALERT_COMMENT_EMAIL_COPY.secondary,
    footerText: ADMIN_ALERT_COMMENT_EMAIL_COPY.footer,
  });

  return {
    to: payload.to,
    subject: `[${SITE_NAME}] ${payload.data.summary}`,
    html: emailTemplate.html,
    text: emailTemplate.text,
    type: payload.template,
  };
}

/**
 * The past_due and the unpaid notice to one team owner. The unpaid copy promises the team data
 * stays, which is true only while `writeFreeSnapshot` in `team-subscription.ts` deletes nothing.
 */
async function renderPaymentStatusEmail(
  payload: Extract<EmailSendJobPayload, { template: PaymentStatusEmailTemplate }>,
): Promise<TransactionalEmailOptions> {
  const { locale, t } = await getEmailTranslator(payload.locale);
  const copy = PAYMENT_STATUS_EMAIL_COPY[payload.template];
  const billingUrl = absoluteLocalizedUrl({
    pathname: `${TEAMS_DASHBOARD_PATH}/${payload.data.teamSlug}/billing`,
    locale,
  });
  const emailTemplate = buildEmailTemplate({
    locale,
    title: t(`${copy}.title`, { teamName: payload.data.teamName }),
    greeting: t("Common.greeting", { username: payload.data.username }),
    intro: t(`${copy}.intro`, { teamName: payload.data.teamName }),
    cta: {
      label: t(`${copy}.buttonLabel`),
      url: billingUrl,
      fallbackText: t("Common.fallbackText"),
    },
    secondaryText: t(`${copy}.secondaryText`),
    footerText: await getCommonFooterText(t),
  });

  return {
    to: payload.to,
    subject: t(`${copy}.subject`, { teamName: payload.data.teamName }),
    html: emailTemplate.html,
    text: emailTemplate.text,
    type: payload.template,
  };
}

/**
 * The EU order confirmation on a durable medium (art. 8(7)): the contract, the consent to an
 * immediate start in the words the buyer saw, and the last day to withdraw.
 */
async function renderOrderConfirmationEmail(payload: OrderConfirmationPayload): Promise<TransactionalEmailOptions> {
  const { locale, t } = await getEmailTranslator(payload.locale);
  const { data } = payload;
  const names = { plan: data.planName, teamName: data.teamName };
  const emailTemplate = buildEmailTemplate({
    locale,
    title: t("OrderConfirmation.title", names),
    greeting: t("Common.greeting", { username: data.username }),
    intro: t("OrderConfirmation.intro", { ...names, startedAt: formatLongDateTime({ date: data.startedAt, locale }) }),
    ...withdrawalParagraphs({ withdrawal: data.withdrawal, locale, t }),
    cta: {
      label: t("OrderConfirmation.buttonLabel"),
      url: absoluteLocalizedUrl({ pathname: `${TEAMS_DASHBOARD_PATH}/${data.teamSlug}/billing`, locale }),
      fallbackText: t("Common.fallbackText"),
    },
    footerText: await getCommonFooterText(t),
  });

  return {
    to: payload.to,
    subject: t("OrderConfirmation.subject", names),
    html: emailTemplate.html,
    text: emailTemplate.text,
    type: payload.template,
  };
}

// The consent sentence and the last day to withdraw. Only an EU/EEA consumer has the right.
function withdrawalParagraphs({
  withdrawal,
  locale,
  t,
}: {
  withdrawal: OrderConfirmationPayload["data"]["withdrawal"];
  locale: Locale;
  t: EmailTranslator;
}): { details?: string; secondaryText?: string } {
  if (!withdrawal) {
    return {};
  }

  return {
    details: withdrawal.consent
      ? t("OrderConfirmation.consentGiven", {
        consentAt: formatLongDateTime({ date: withdrawal.consent.at, locale }),
        consentText: withdrawal.consent.text,
      })
      : t("OrderConfirmation.consentNotGiven"),
    secondaryText: t("OrderConfirmation.secondaryText", {
      windowEndsAt: formatLongDateTime({ date: withdrawal.windowEndsAt, locale }),
    }),
  };
}

/** The EU withdrawal receipt (art. 11(3)): what we received, when, and what we refund. */
async function renderWithdrawalReceiptEmail(
  payload: Extract<EmailSendJobPayload, { template: typeof EMAIL_TEMPLATE_TYPES.WITHDRAWAL_RECEIPT }>,
): Promise<TransactionalEmailOptions> {
  const { locale, t } = await getEmailTranslator(payload.locale);
  const { data } = payload;
  const withdrawnAt = formatLongDateTime({ date: data.withdrawnAt, locale });
  const emailTemplate = buildEmailTemplate({
    locale,
    title: t("WithdrawalReceipt.title"),
    greeting: t("Common.greeting", { username: data.name }),
    intro: t("WithdrawalReceipt.intro", { plan: data.planName, teamName: data.teamName, withdrawnAt }),
    details: [
      t("WithdrawalReceipt.detailName", { name: data.name }),
      t("WithdrawalReceipt.detailEmail", { email: payload.to }),
      t("WithdrawalReceipt.detailContract", { plan: data.planName, startedAt: formatLongDateTime({ date: data.startedAt, locale }) }),
      t("WithdrawalReceipt.detailWithdrawal", { withdrawnAt }),
    ].join("\n"),
    detailsKeepLineBreaks: true,
    secondaryText: t("WithdrawalReceipt.refund", {
      kind: data.refund.kind,
      amount: formatPrice({ amount: data.refund.amount, currency: data.refund.currency, locale }),
      days: REFUND_DEADLINE_DAYS,
    }),
    footerText: await getCommonFooterText(t),
  });

  return {
    to: payload.to,
    subject: t("WithdrawalReceipt.subject"),
    html: emailTemplate.html,
    text: emailTemplate.text,
    type: payload.template,
  };
}

export async function sendPasswordResetEmail({
  email,
  resetToken,
  username,
  // Resolved by the caller via getUserLocale() when available (request-scoped);
  // the queue consumer has no request context, so it can't resolve this itself.
  locale = DEFAULT_LOCALE,
}: {
  email: string;
  resetToken: string;
  username: string;
  locale?: Locale;
}) {
  await queueTransactionalEmail({
    to: email,
    template: EMAIL_TEMPLATE_TYPES.PASSWORD_RESET,
    locale,
    data: {
      resetToken,
      username,
    },
  });
}

export async function sendVerificationEmail({
  email,
  verificationToken,
  username,
  // Resolved by the caller via getUserLocale() when available (request-scoped);
  // the queue consumer has no request context, so it can't resolve this itself.
  locale = DEFAULT_LOCALE,
}: {
  email: string;
  verificationToken: string;
  username: string;
  locale?: Locale;
}) {
  await queueTransactionalEmail({
    to: email,
    template: EMAIL_TEMPLATE_TYPES.EMAIL_VERIFICATION,
    locale,
    data: {
      verificationToken,
      username,
    },
  });
}

export async function sendTeamInvitationEmail({
  email,
  invitationToken,
  teamName,
  inviterName,
  // The recipient may not be a user yet, so the caller resolves it (see `inviteUserToTeam`).
  locale = DEFAULT_LOCALE,
}: {
  email: string;
  invitationToken: string;
  teamName: string;
  inviterName: string;
  locale?: Locale;
}) {
  await queueTransactionalEmail({
    to: email,
    template: EMAIL_TEMPLATE_TYPES.TEAM_INVITATION,
    locale,
    data: {
      invitationToken,
      inviterName,
      teamName,
    },
  });
}

export async function sendBanNoticeEmail({
  email,
  username,
  externalReason,
  subscriptionCancelled,
}: {
  email: string;
  username: string;
  /** Staff-written, sent verbatim. Absent = the notice carries no reason block. */
  externalReason?: string;
  subscriptionCancelled: boolean;
}): Promise<void> {
  await queueTransactionalEmail({
    to: email,
    template: EMAIL_TEMPLATE_TYPES.BAN_NOTICE,
    data: { username, externalReason, subscriptionCancelled },
  });
}

export async function sendUnbanNoticeEmail({
  email,
  username,
  externalReason,
  cancelledSubscriptionCount,
}: {
  email: string;
  username: string;
  externalReason?: string;
  cancelledSubscriptionCount: number;
}): Promise<void> {
  await queueTransactionalEmail({
    to: email,
    template: EMAIL_TEMPLATE_TYPES.UNBAN_NOTICE,
    data: { username, externalReason, cancelledSubscriptionCount },
  });
}

/** The payment notice to one team owner, in the owner's language. */
export async function sendPaymentStatusEmail({
  email,
  template,
  username,
  teamName,
  teamSlug,
  locale = DEFAULT_LOCALE,
}: {
  email: string;
  template: PaymentStatusEmailTemplate;
  username: string;
  teamName: string;
  teamSlug: string;
  locale?: Locale;
}): Promise<void> {
  await queueTransactionalEmail({
    to: email,
    template,
    locale,
    data: { username, teamName, teamSlug },
  });
}

/**
 * Saves the EU order confirmation to the user who ordered as a D1 job row, keyed by
 * `dedupeKey`, and does not send it. Rejects when the insert fails. `sendSavedEmail` sends it.
 */
export async function saveOrderConfirmationEmail({
  dedupeKey,
  email,
  username,
  teamName,
  teamSlug,
  planName,
  startedAt,
  withdrawal,
  locale = DEFAULT_LOCALE,
}: {
  dedupeKey: string;
  email: string;
  username: string;
  teamName: string;
  teamSlug: string;
  planName: string;
  startedAt: Date;
  /** Null for a business or a customer outside the EU/EEA. `consent` is null without an immediate start. */
  withdrawal: { windowEndsAt: Date; consent: { at: Date; text: string } | null } | null;
  locale?: Locale;
}): Promise<SavedEmail> {
  const saved: SavedEmail = {
    dedupeKey,
    runAt: new Date(),
    payload: {
      to: email,
      template: EMAIL_TEMPLATE_TYPES.ORDER_CONFIRMATION,
      locale,
      data: {
        username,
        teamName,
        teamSlug,
        planName,
        startedAt: startedAt.toISOString(),
        withdrawal: withdrawal
          ? {
            windowEndsAt: withdrawal.windowEndsAt.toISOString(),
            consent: withdrawal.consent ? { at: withdrawal.consent.at.toISOString(), text: withdrawal.consent.text } : null,
          }
          : null,
      },
    },
  };
  // Local mode has no cron to send a row, so `sendSavedEmail` only logs the email there.
  if (!isLocalMode) {
    await persistScheduledJob({ type: SCHEDULED_JOB_TYPES.EMAIL_SEND, ...saved });
  }

  return saved;
}

/** The EU withdrawal receipt to the user who withdrew. `refund.amount` is in minor units. */
export async function sendWithdrawalReceiptEmail({
  email,
  name,
  teamName,
  planName,
  startedAt,
  withdrawnAt,
  refund,
  locale = DEFAULT_LOCALE,
}: {
  email: string;
  name: string;
  teamName: string;
  planName: string;
  startedAt: Date;
  withdrawnAt: Date;
  refund: { kind: WithdrawalRefundKind; amount: number; currency: string };
  locale?: Locale;
}): Promise<void> {
  await queueTransactionalEmail({
    to: email,
    template: EMAIL_TEMPLATE_TYPES.WITHDRAWAL_RECEIPT,
    locale,
    data: {
      name,
      teamName,
      planName,
      startedAt: startedAt.toISOString(),
      withdrawnAt: withdrawnAt.toISOString(),
      refund,
    },
  });
}

/**
 * One admin alert email for each recipient, in one queue batch. The queue carries the user id, not
 * the address. The text is the push summary only. The dedupe key stops a second send on a retry.
 */
export async function sendAdminAlertEmails({
  alertId,
  recipients,
  title,
  summary,
}: {
  alertId: string;
  recipients: readonly { userId: string; dedupeKey: string }[];
  title: string;
  summary: string;
}): Promise<void> {
  await enqueueTransactionalEmails({
    emails: recipients.map(({ userId, dedupeKey }) => ({
      payload: { userId, template: EMAIL_TEMPLATE_TYPES.ADMIN_ALERT, data: { alertId, title, summary } },
      dedupeKey,
    })),
  });
}

/**
 * One comment email for each recipient, in one queue batch. The queue carries the user id, not the
 * address. The summary is one line for each recipient. The dedupe key stops a second send on a retry.
 */
export async function sendAdminAlertCommentEmails({
  alertId,
  recipients,
}: {
  alertId: string;
  recipients: readonly { userId: string; dedupeKey: string; summary: string }[];
}): Promise<void> {
  if (recipients.length === 0) {
    return;
  }

  await enqueueTransactionalEmails({
    emails: recipients.map(({ userId, dedupeKey, summary }) => ({
      payload: { userId, template: EMAIL_TEMPLATE_TYPES.ADMIN_ALERT_COMMENT, data: { alertId, summary } },
      dedupeKey,
    })),
  });
}

type EmailTranslator = Awaited<ReturnType<typeof getEmailTranslator>>["t"];

/** An email job row in D1 that no queue message has sent yet. */
export interface SavedEmail {
  dedupeKey: string;
  payload: EmailSendJobPayload;
  runAt: Date;
}

type AdminAlertEmailJobPayload = Extract<EmailSendJobPayload, { template: typeof EMAIL_TEMPLATE_TYPES.ADMIN_ALERT }>;
/** The admin alert email after the send-time check: the address replaces the user id. */
type AdminAlertEmail = Omit<AdminAlertEmailJobPayload, "userId"> & { to: string };
type AdminAlertCommentEmailJobPayload = Extract<
  EmailSendJobPayload,
  { template: typeof EMAIL_TEMPLATE_TYPES.ADMIN_ALERT_COMMENT }
>;
type AdminAlertCommentEmail = Omit<AdminAlertCommentEmailJobPayload, "userId"> & { to: string };
/** What the renderer takes: a queued email, or an admin email after its send-time check. */
type RenderableEmailPayload = EmailSendJobPayload | AdminAlertEmail | AdminAlertCommentEmail;
type OrderConfirmationPayload = Extract<EmailSendJobPayload, { template: typeof EMAIL_TEMPLATE_TYPES.ORDER_CONFIRMATION }>;
