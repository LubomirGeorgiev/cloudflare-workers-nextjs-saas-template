import type { TranslatorNamespace } from "./translator";

type StripClientPrefix<Namespace> = Namespace extends `Client.${infer Path}` ? Path : never;

/** A namespace path under `Client` — the argument a client component passes to `useTranslations`, minus that prefix. */
export type ClientNamespace = StripClientPrefix<Extract<TranslatorNamespace, `Client.${string}`>>;

interface ClientMessageScope {
  /** Files and directories, relative to `src/`, whose render tree this provider wraps. */
  entryPaths: readonly string[];
  /** Namespaces the provider serializes. A parent path also covers its children. */
  namespaces: readonly ClientNamespace[];
}

// One entry per `AppIntlProvider` in the tree. A nested provider REPLACES its parent's
// messages rather than merging them, so each list must cover its whole subtree on its own.
// `client-namespaces.test.ts` walks the import graph from each `entryPaths` and fails when a list
// misses a namespace the subtree reads, or carries one it does not.
export const CLIENT_MESSAGE_SCOPES = {
  // The root shell's own chrome — the toaster, the top loader, the verification dialog. Route
  // groups nest their own provider below it, so page copy never belongs here.
  root: {
    entryPaths: ["components/root-shell.tsx", "app/[locale]/layout.tsx"],
    namespaces: ["AskiChatBanner", "Auth.EmailVerificationDialog", "Settings.Nav"],
  },
  marketing: {
    entryPaths: ["app/[locale]/(marketing)"],
    namespaces: [
      "Common",
      "Landing.Cta",
      "Landing.DeployTerminal",
      "LocaleSwitcher",
      "Nav",
      "ThemeSwitch",
    ],
  },
  blog: {
    entryPaths: ["app/[locale]/(marketing)/blog"],
    namespaces: ["Blog.PostNotFound"],
  },
  docs: {
    entryPaths: ["app/[locale]/(marketing)/docs"],
    namespaces: [
      "Common",
      "Docs.ApiReference",
      "Docs.MarkdownButton",
      "Docs.Navigation",
      "Docs.Search",
      "Mcp",
    ],
  },
  auth: {
    entryPaths: ["app/[locale]/(auth)"],
    namespaces: [
      "Auth.Common",
      "Auth.ForgotPassword",
      "Auth.GoogleCallback",
      "Auth.ResetPassword",
      "Auth.SignIn",
      "Auth.SignUp",
      "Auth.TeamInvite",
      "Auth.VerifyEmail",
      "Common",
      "LocaleSwitcher",
      "Nav",
      // `useSignOut` toasts: the team invite page signs out a wrong account.
      "Settings.Nav",
      "ThemeSwitch",
      "Validation",
    ],
  },
  legal: {
    entryPaths: ["app/[locale]/(legal)"],
    namespaces: ["Common", "LocaleSwitcher", "Nav", "ThemeSwitch"],
  },
  dashboard: {
    entryPaths: ["app/[locale]/(app)/(dashboard)"],
    namespaces: [
      "ApiScopeSummary",
      "ApiScopes",
      "Common",
      "Dashboard.Teams",
      "Mcp",
      "RestApi",
      "Settings.ApiKeys",
      "Settings.Nav",
      "Sidebar",
      "ThemeSwitch",
      "Validation",
    ],
  },
  teamBilling: {
    entryPaths: ["app/[locale]/(app)/(dashboard)/dashboard/teams/[teamSlug]/billing"],
    namespaces: [
      "Common",
      "Dashboard.Billing",
      "Errors",
      "Sidebar",
    ],
  },
  settings: {
    entryPaths: ["app/[locale]/(app)/(settings)"],
    namespaces: [
      "ApiScopeSummary",
      "ApiScopes",
      "Common",
      "Dashboard.Teams",
      "Errors",
      "Mcp",
      "RestApi",
      "Settings.ApiKeys",
      "Settings.ConnectedApps",
      "Settings.Device",
      "Settings.Language",
      "Settings.Nav",
      "Settings.Profile",
      "Settings.Security",
      "Settings.Sessions",
      "Sidebar",
      "ThemeSwitch",
      "Validation",
    ],
  },
  admin: {
    entryPaths: ["app/[locale]/(app)/(admin)"],
    namespaces: [
      "Admin.OAuthApps",
      "Admin.UserDetail",
      "ApiScopeSummary",
      "ApiScopes",
      "Common",
      "Dashboard.Teams",
      "MultiSelect",
      "Settings.ApiKeys",
      "Settings.Nav",
      "Sidebar",
      "ThemeSwitch",
      "Validation",
    ],
  },
  oauth: {
    entryPaths: ["app/[locale]/(app)/oauth"],
    namespaces: ["ApiScopes", "OAuth"],
  },
} as const satisfies Record<string, ClientMessageScope>;
