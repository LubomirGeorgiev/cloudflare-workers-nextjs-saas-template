import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  GOOGLE_OAUTH_CODE_VERIFIER_COOKIE_NAME,
  GOOGLE_OAUTH_LOCALE_COOKIE_NAME,
  GOOGLE_OAUTH_STATE_COOKIE_NAME,
} from "@/constants";
import { ENABLED_LOCALES } from "@/i18n/config";

const {
  batchMock,
  cookieJar,
  cookieStoreMock,
  createAndStoreSessionMock,
  createSessionUnlessBannedMock,
  deleteAllSessionsMock,
  deleteMock,
  findUserMock,
  getNewAccountLocaleMock,
  insertValuesMock,
  invalidateCmsAuthorMock,
  isGoogleSSOEnabledMock,
  runInBackgroundMock,
  parseGoogleIdTokenMock,
  updateSetMock,
} = vi.hoisted(() => {
  const jar = new Map<string, string>();
  const insertReturning = vi.fn(async () => [{ id: "new-user", email: "new@example.com", emailVerified: new Date() }]);
  const updateReturning = vi.fn(async () => [{ id: "existing-user" }]);

  return {
    batchMock: vi.fn(async () => [[{ id: "existing-user" }], undefined]),
    cookieJar: jar,
    cookieStoreMock: {
      get: vi.fn((name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined)),
      delete: vi.fn((cookie: { name: string; path?: string }) => jar.delete(cookie.name)),
    },
    createAndStoreSessionMock: vi.fn(),
    createSessionUnlessBannedMock: vi.fn(),
    deleteAllSessionsMock: vi.fn(async () => undefined),
    deleteMock: vi.fn((table: unknown) => ({ where: () => ({ table }) })),
    findUserMock: vi.fn(),
    getNewAccountLocaleMock: vi.fn(),
    insertValuesMock: vi.fn(() => ({ returning: insertReturning })),
    invalidateCmsAuthorMock: vi.fn(async () => undefined),
    isGoogleSSOEnabledMock: vi.fn(async () => true),
    parseGoogleIdTokenMock: vi.fn(),
    runInBackgroundMock: vi.fn(),
    updateSetMock: vi.fn(() => ({ where: () => ({ returning: updateReturning }) })),
  };
});

vi.mock("server-only", () => ({}));

const actionClientMock = {
  action: (handler: (args: { parsedInput: unknown }) => unknown) => {
    return (input?: unknown) => handler({ parsedInput: input });
  },
  inputSchema() {
    return actionClientMock;
  },
  metadata() {
    return actionClientMock;
  },
};

vi.mock("@/lib/safe-action", () => ({ actionClient: actionClientMock }));
vi.mock("next/headers", () => ({ cookies: async () => cookieStoreMock }));

vi.mock("@/db", () => ({
  getDB: () => ({
    insert: () => ({ values: insertValuesMock }),
    update: () => ({ set: updateSetMock }),
    delete: deleteMock,
    batch: batchMock,
    query: { userTable: { findFirst: findUserMock } },
  }),
}));

vi.mock("@/db/schema", () => ({
  adminNotificationPreferenceTable: { userId: "adminNotificationPreference.userId" },
  passKeyCredentialTable: { userId: "userId" },
  pushSubscriptionTable: { userId: "pushSubscription.userId" },
  userTable: { id: "id", email: "email" },
}));
vi.mock("@/utils/kv-session", () => ({ deleteAllSessionsOfUser: deleteAllSessionsMock }));
vi.mock("@/lib/cms/cms-author-cache-invalidation", () => ({
  invalidateCmsAuthorAfterUserWrite: invalidateCmsAuthorMock,
}));
vi.mock("@/utils/run-in-background", () => ({ runInBackground: runInBackgroundMock }));

vi.mock("@/lib/sso/google-sso", () => ({
  validateGoogleAuthorizationCode: vi.fn(async () => "id-token"),
  parseGoogleIdToken: parseGoogleIdTokenMock,
}));

const GOOGLE_CLAIMS = {
  sub: "google-sub",
  email: "new@example.com",
  email_verified: true,
  given_name: "New",
};

vi.mock("@/utils/auth", () => ({
  createAndStoreSession: createAndStoreSessionMock,
  createSessionUnlessBanned: createSessionUnlessBannedMock,
}));
vi.mock("@/flags", () => ({ isGoogleSSOEnabled: isGoogleSSOEnabledMock }));
vi.mock("@/utils/get-IP", () => ({ getIP: vi.fn(async () => "127.0.0.1") }));
vi.mock("@/utils/email-verification", () => ({ sendUserVerificationEmail: vi.fn() }));
vi.mock("@/lib/auth/blocked-email-guard", () => ({ assertEmailNotBlocked: vi.fn() }));
vi.mock("@/lib/account/ban", () => ({ assertNotBanned: vi.fn() }));
vi.mock("@/i18n/new-account-locale", () => ({ getNewAccountLocale: getNewAccountLocaleMock }));

// The real module reads Worker bindings at import time; only the pass-through matters here.
vi.mock("@/utils/with-rate-limit", () => ({
  RATE_LIMITS: { GOOGLE_SSO_CALLBACK: { identifier: "google-sso-callback", limit: 1, windowInSeconds: 1 } },
  withRateLimit: vi.fn(async (action: () => Promise<unknown>) => action()),
}));

const { googleSSOCallbackAction } = await import("./google-callback.action");
const { validateGoogleAuthorizationCode } = await import("@/lib/sso/google-sso");

const STATE = "state-value";
const CALLBACK_INPUT = { code: "auth-code", state: STATE };
const entryLocale = ENABLED_LOCALES[ENABLED_LOCALES.length - 1];
const OAUTH_COOKIE_NAMES = [
  GOOGLE_OAUTH_STATE_COOKIE_NAME,
  GOOGLE_OAUTH_CODE_VERIFIER_COOKIE_NAME,
  GOOGLE_OAUTH_LOCALE_COOKIE_NAME,
];

function expectOAuthCookiesDeleted() {
  for (const name of OAUTH_COOKIE_NAMES) {
    expect(cookieJar.has(name)).toBe(false);
    // The route sets them on `/`; a delete on another path would leave them in the browser.
    expect(cookieStoreMock.delete).toHaveBeenCalledWith({ name, path: "/" });
  }
}

describe("googleSSOCallbackAction", () => {
  beforeEach(() => {
    cookieJar.set(GOOGLE_OAUTH_STATE_COOKIE_NAME, STATE);
    cookieJar.set(GOOGLE_OAUTH_CODE_VERIFIER_COOKIE_NAME, "verifier");
    cookieJar.set(GOOGLE_OAUTH_LOCALE_COOKIE_NAME, entryLocale);
    getNewAccountLocaleMock.mockResolvedValue(entryLocale);
    createAndStoreSessionMock.mockResolvedValue({ preferredLocale: entryLocale });
    createSessionUnlessBannedMock.mockResolvedValue({ preferredLocale: entryLocale });
    parseGoogleIdTokenMock.mockReturnValue(GOOGLE_CLAIMS);
  });

  afterEach(() => {
    cookieJar.clear();
    vi.clearAllMocks();
  });

  test("passes the saved entry locale to the new account and deletes the OAuth cookies", async () => {
    findUserMock.mockResolvedValue(undefined);

    await expect(googleSSOCallbackAction(CALLBACK_INPUT)).resolves.toEqual({
      success: true,
      preferredLocale: entryLocale,
    });

    expect(getNewAccountLocaleMock).toHaveBeenCalledWith({ entryLocale });
    expect(insertValuesMock).toHaveBeenCalledWith(expect.objectContaining({ preferredLocale: entryLocale }));
    expectOAuthCookiesDeleted();
  });

  // `getNewAccountLocale` owns the fallback to the request locale; its own test pins that.
  test("passes no entry locale when the cookie is missing", async () => {
    cookieJar.delete(GOOGLE_OAUTH_LOCALE_COOKIE_NAME);
    findUserMock.mockResolvedValue(undefined);

    await googleSSOCallbackAction(CALLBACK_INPUT);

    expect(getNewAccountLocaleMock).toHaveBeenCalledWith({ entryLocale: undefined });
  });

  test("leaves the stored preference of an existing Google user untouched", async () => {
    findUserMock.mockResolvedValueOnce({ id: "existing-user" });

    await googleSSOCallbackAction(CALLBACK_INPUT);

    expect(getNewAccountLocaleMock).not.toHaveBeenCalled();
    expect(insertValuesMock).not.toHaveBeenCalled();
    expect(updateSetMock).not.toHaveBeenCalled();
    expectOAuthCookiesDeleted();
  });

  test("does not write a locale when it links Google to an existing email account", async () => {
    findUserMock
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ id: "existing-user", avatar: null, emailVerified: new Date() });

    await googleSSOCallbackAction(CALLBACK_INPUT);

    expect(getNewAccountLocaleMock).not.toHaveBeenCalled();
    expect(updateSetMock).toHaveBeenCalledWith(expect.not.objectContaining({ preferredLocale: expect.anything() }));
  });

  test("runs the CMS author purge of a linked account in the background and does not wait for it", async () => {
    const existingUser = { id: "existing-user", avatar: null, emailVerified: new Date() };
    const pendingPurge = new Promise<undefined>(() => {});
    findUserMock.mockResolvedValueOnce(undefined).mockResolvedValueOnce(existingUser);
    invalidateCmsAuthorMock.mockReturnValueOnce(pendingPurge);

    await expect(googleSSOCallbackAction(CALLBACK_INPUT)).resolves.toEqual({
      success: true,
      preferredLocale: entryLocale,
    });

    expect(invalidateCmsAuthorMock).toHaveBeenCalledWith({
      userId: "existing-user",
      before: existingUser,
      after: { id: "existing-user" },
    });
    expect(runInBackgroundMock).toHaveBeenCalledWith({ operation: expect.any(String), promise: pendingPurge });
  });

  test("stores the Google email claim in canonical form", async () => {
    parseGoogleIdTokenMock.mockReturnValueOnce({ ...GOOGLE_CLAIMS, email: " New@Example.COM " });
    findUserMock.mockResolvedValue(undefined);

    await googleSSOCallbackAction(CALLBACK_INPUT);

    expect(insertValuesMock).toHaveBeenCalledWith(expect.objectContaining({ email: "new@example.com" }));
  });

  test("links Google to a verified account and keeps its credentials and sessions", async () => {
    findUserMock
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ id: "existing-user", avatar: null, emailVerified: new Date() });

    await expect(googleSSOCallbackAction(CALLBACK_INPUT)).resolves.toMatchObject({ success: true });

    expect(updateSetMock).toHaveBeenCalledWith(expect.not.objectContaining({ passwordHash: expect.anything() }));
    expect(deleteAllSessionsMock).not.toHaveBeenCalled();
    expect(batchMock).not.toHaveBeenCalled();
    expect(createSessionUnlessBannedMock).toHaveBeenCalledWith(expect.objectContaining({ userId: "existing-user" }));
  });

  // A stranger can pre-register the address with a password; Google proves the real owner.
  test("ends sessions before and after it clears the credentials of an unverified account it reclaims", async () => {
    findUserMock
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ id: "existing-user", avatar: null, emailVerified: null });

    await expect(googleSSOCallbackAction(CALLBACK_INPUT)).resolves.toMatchObject({ success: true });

    expect(deleteAllSessionsMock).toHaveBeenCalledTimes(2);
    expect(deleteAllSessionsMock).toHaveBeenNthCalledWith(2, "existing-user");
    expect(updateSetMock).toHaveBeenCalledWith(expect.objectContaining({
      googleAccountId: GOOGLE_CLAIMS.sub,
      passwordHash: null,
      emailVerified: expect.any(Date),
    }));
    // The claim drops the passkeys, the push devices of every channel, and then the admin cleanup
    // (admin devices and the email choice) of the old claimant, in the same batch.
    const { adminNotificationPreferenceTable, passKeyCredentialTable, pushSubscriptionTable } = await import("@/db/schema");
    expect(deleteMock.mock.calls.map(([table]) => table)).toEqual([
      passKeyCredentialTable,
      pushSubscriptionTable,
      pushSubscriptionTable,
      adminNotificationPreferenceTable,
    ]);
    expect(batchMock).toHaveBeenCalledTimes(1);

    // The revoke after the batch is the one that a session written before the claim cannot outlive.
    const [firstRevoke, finalRevoke] = deleteAllSessionsMock.mock.invocationCallOrder;
    const [claim] = batchMock.mock.invocationCallOrder;
    expect(firstRevoke).toBeLessThan(claim);
    expect(claim).toBeLessThan(finalRevoke);
    expect(finalRevoke).toBeLessThan(createSessionUnlessBannedMock.mock.invocationCallOrder[0]);
  });

  test("does not sign in when the revoke after the claim fails", async () => {
    findUserMock
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ id: "existing-user", avatar: null, emailVerified: null });
    deleteAllSessionsMock
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("KV down"));

    await expect(googleSSOCallbackAction(CALLBACK_INPUT)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });

    expect(batchMock).toHaveBeenCalledTimes(1);
    expect(createSessionUnlessBannedMock).not.toHaveBeenCalled();
  });

  test("does not reclaim or sign in when the session delete fails", async () => {
    findUserMock
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ id: "existing-user", avatar: null, emailVerified: null });
    deleteAllSessionsMock.mockRejectedValueOnce(new Error("KV down"));

    await expect(googleSSOCallbackAction(CALLBACK_INPUT)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });

    expect(batchMock).not.toHaveBeenCalled();
    expect(createSessionUnlessBannedMock).not.toHaveBeenCalled();
  });

  test("refuses to link an existing account when Google did not verify the email", async () => {
    parseGoogleIdTokenMock.mockReturnValueOnce({ ...GOOGLE_CLAIMS, email_verified: false });
    findUserMock
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ id: "existing-user", avatar: null, emailVerified: new Date() });

    await expect(googleSSOCallbackAction(CALLBACK_INPUT)).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });

    expect(updateSetMock).not.toHaveBeenCalled();
    expect(createSessionUnlessBannedMock).not.toHaveBeenCalled();
  });

  test("refuses before it reads a cookie when Google SSO is disabled", async () => {
    isGoogleSSOEnabledMock.mockResolvedValueOnce(false);

    await expect(googleSSOCallbackAction(CALLBACK_INPUT)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(cookieStoreMock.get).not.toHaveBeenCalled();
  });

  test("deletes the OAuth cookies when the code exchange fails", async () => {
    vi.mocked(validateGoogleAuthorizationCode).mockRejectedValueOnce(new Error("invalid_grant"));

    await expect(googleSSOCallbackAction(CALLBACK_INPUT)).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    expectOAuthCookiesDeleted();
  });

  // A forged callback does not know the state, so it must not end a real sign-in in progress.
  test("keeps the OAuth cookies when the state does not match", async () => {
    await expect(googleSSOCallbackAction({ ...CALLBACK_INPUT, state: `${STATE}-forged` }))
      .rejects.toMatchObject({ code: "NOT_AUTHORIZED" });

    expect(cookieStoreMock.delete).not.toHaveBeenCalled();
    expect(validateGoogleAuthorizationCode).not.toHaveBeenCalled();
  });
});
