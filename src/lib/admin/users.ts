import "server-only";

import { and, eq, isNotNull, like, sql } from "drizzle-orm";

import { ROLES_ENUM, type UserRole } from "@/app/enums";
import { getDB } from "@/db";
import { userTable } from "@/db/schema";
import { ActionError } from "@/lib/action-error";
import { isBanned } from "@/lib/account/ban";
import { revokeInternalApiKeysForUser } from "@/lib/admin/admin-api-keys";
import { adminNotificationCleanupStatements } from "@/lib/push/admin-notification-cleanup";
import { updateAllSessionsOfUser } from "@/utils/kv-session";

// User administration for the admin panel and the internal REST and MCP surface. These functions do
// not authorize: the panel uses `requireAdmin` and the internal API uses `assertAdminPrincipal`.
// Always put a guard in front of them.

/** Projection every admin listing shows; never widens to the password or token columns. */
const ADMIN_USER_COLUMNS = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
  role: true,
  emailVerified: true,
  createdAt: true,
  lastActiveAt: true,
  bannedAt: true,
} as const;

export interface AdminUserSummary {
  id: string;
  email: string | null;
  name: string | null;
  role: UserRole;
  /**
   * Email verification only. Do not widen it to mean "banned": it is already
   * published in `adminUserSchema`, so adding a field is compatible and redefining one is not.
   */
  status: "active" | "inactive";
  createdAt: Date;
  lastActiveAt: Date | null;
  /** Set = suspended. Takes precedence over `status` wherever both are shown. */
  bannedAt: Date | null;
}

export interface AdminUserPage {
  users: AdminUserSummary[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

interface AdminUserRow {
  id: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  role: UserRole;
  emailVerified: Date | null;
  createdAt: Date;
  lastActiveAt: Date | null;
  bannedAt: Date | null;
}

function toSummary(user: AdminUserRow): AdminUserSummary {
  return {
    id: user.id,
    email: user.email,
    name: user.firstName && user.lastName ? `${user.firstName} ${user.lastName}` : null,
    role: user.role,
    status: user.emailVerified ? "active" : "inactive",
    createdAt: user.createdAt,
    lastActiveAt: user.lastActiveAt,
    bannedAt: user.bannedAt,
  };
}

export async function listAdminUsers({
  page,
  pageSize,
  emailFilter,
  bannedOnly,
}: {
  page: number;
  pageSize: number;
  emailFilter?: string;
  /** Narrows to suspended accounts, which is how staff work through an abuse wave. */
  bannedOnly?: boolean;
}): Promise<AdminUserPage> {
  const db = getDB();
  const offset = (page - 1) * pageSize;

  // The count and the page must filter identically, so each condition is written once and both
  // sides express it — one as a drizzle operator, one as a relational filter.
  const emailPattern = emailFilter ? `%${emailFilter}%` : null;

  const countConditions = [
    emailPattern ? like(userTable.email, emailPattern) : undefined,
    bannedOnly ? isNotNull(userTable.bannedAt) : undefined,
  ].filter((condition) => condition !== undefined);

  const [[{ count }], users] = await Promise.all([
    db
      .select({ count: sql<number>`count(*)` })
      .from(userTable)
      .where(countConditions.length > 0 ? and(...countConditions) : undefined),
    db.query.userTable.findMany({
      columns: ADMIN_USER_COLUMNS,
      // An empty filter object and no filter at all are not the same request to drizzle, so an
      // unfiltered listing passes `undefined` rather than `{}`.
      where: countConditions.length > 0
        ? {
            ...(emailPattern ? { email: { like: emailPattern } } : {}),
            ...(bannedOnly ? { bannedAt: { isNotNull: true } } : {}),
          }
        : undefined,
      orderBy: { createdAt: "desc" },
      limit: pageSize,
      offset,
    }),
  ]);

  return {
    users: users.map(toSummary),
    totalCount: count,
    page,
    pageSize,
    totalPages: Math.ceil(count / pageSize),
  };
}

export async function getAdminUserSummary({ userId }: { userId: string }): Promise<AdminUserSummary> {
  const user = await getDB().query.userTable.findFirst({
    where: { id: userId },
    columns: ADMIN_USER_COLUMNS,
  });

  if (!user) {
    throw new ActionError("NOT_FOUND", "User not found");
  }

  return toSummary(user);
}

/** Adds the columns only the one-user page shows to the listing projection. */
const ADMIN_USER_DETAIL_COLUMNS = {
  ...ADMIN_USER_COLUMNS,
  avatar: true,
  updatedAt: true,
  signUpIpAddress: true,
  googleAccountId: true,
  passwordHash: true,
} as const;

const ADMIN_PASSKEY_COLUMNS = {
  id: true,
  aaguid: true,
  counter: true,
  userAgent: true,
  createdAt: true,
} as const;

interface AdminUserDetail {
  id: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  avatar: string | null;
  role: UserRole;
  emailVerified: Date | null;
  /** The hash itself never leaves this module; the page only reports whether one is set. */
  hasPassword: boolean;
  googleAccountId: string | null;
  signUpIpAddress: string | null;
  createdAt: Date;
  updatedAt: Date;
  lastActiveAt: Date | null;
  bannedAt: Date | null;
  passkeys: AdminUserPasskey[];
}

export interface AdminUserPasskey {
  id: string;
  aaguid: string | null;
  counter: number;
  userAgent: string | null;
  createdAt: Date;
}

export async function getAdminUserDetail({ userId }: { userId: string }): Promise<AdminUserDetail> {
  const db = getDB();

  const [user, passkeys] = await Promise.all([
    db.query.userTable.findFirst({ where: { id: userId }, columns: ADMIN_USER_DETAIL_COLUMNS }),
    db.query.passKeyCredentialTable.findMany({
      where: { userId },
      columns: ADMIN_PASSKEY_COLUMNS,
      orderBy: { createdAt: "desc" },
    }),
  ]);

  if (!user) {
    throw new ActionError("NOT_FOUND", "User not found");
  }

  const { passwordHash, ...rest } = user;

  return { ...rest, hasPassword: Boolean(passwordHash), passkeys };
}

function logDemotionCleanupFailure(step: string) {
  return (error: unknown) => {
    console.error(`Role demotion cleanup failed: ${step}`, error);
  };
}

// Import on demotion only. The grant module imports `cloudflare:workers` through the OAuth provider,
// and the build-time OpenAPI generator, which imports this file, cannot resolve it outside workerd.
async function revokeInternalOAuthGrants(userId: string): Promise<number> {
  const { revokeInternalOAuthGrantsForUser } = await import("@/lib/admin/admin-oauth-grants");

  return revokeInternalOAuthGrantsForUser(userId);
}

/**
 * The only code that writes `user.role`. Order: write the role, revoke internal keys and grants,
 * then refresh sessions last so no bearer snapshot outlives its revocation. A banned account cannot
 * be promoted. See "The internal admin surface" in docs/api-and-mcp-internals.md.
 */
export async function setUserRole({
  userId,
  role,
}: {
  userId: string;
  role: UserRole;
}): Promise<AdminUserSummary> {
  const db = getDB();

  // Read before the write, or ban → promote → unban walks around `banUser`'s refusal and yields
  // an admin. Only the promotion needs it, so a demotion still costs one statement.
  if (role === ROLES_ENUM.ADMIN) {
    const target = await db.query.userTable.findFirst({
      where: { id: userId },
      columns: { bannedAt: true },
    });

    if (!target) {
      throw new ActionError("NOT_FOUND", "User not found");
    }

    if (isBanned(target)) {
      throw new ActionError(
        "PRECONDITION_FAILED",
        "This account is banned. Unban it before giving it the admin role.",
      );
    }
  }

  const updateRole = db
    .update(userTable)
    .set({ role })
    .where(eq(userTable.id, userId))
    .returning({ id: userTable.id });
  // A demotion removes the push devices and the email choice in the same batch, so a former
  // admin never gets one more alert.
  const updated = role === ROLES_ENUM.ADMIN
    ? await updateRole
    : (await db.batch([updateRole, ...adminNotificationCleanupStatements({ db, userId })]))[0];

  if (updated.length === 0) {
    throw new ActionError("NOT_FOUND", "User not found");
  }

  if (role !== ROLES_ENUM.ADMIN) {
    // D1 has no transactions, so the role write is already durable and neither cleanup may stop
    // step 3 — the cookie session carries the old role until it is refreshed, and `requireAdmin`
    // trusts it. Each gets its own `.catch`, so one store failing cannot skip the other.
    await Promise.all([
      revokeInternalApiKeysForUser(userId).catch(logDemotionCleanupFailure("internal API keys")),
      revokeInternalOAuthGrants(userId).catch(logDemotionCleanupFailure("internal OAuth grants")),
    ]);
  }

  await updateAllSessionsOfUser(userId);

  return getAdminUserSummary({ userId });
}
