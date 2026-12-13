import {
  ADMIN_ROLE_REFRESH_INTERVAL_MS,
  ADMIN_SESSION_ABSOLUTE_TIMEOUT_SECONDS,
  ADMIN_SESSION_IDLE_TIMEOUT_SECONDS,
  ADMIN_SESSION_MAX_AGE_SECONDS,
} from "./admin-session-constants";
import { allMenus, DEFAULT_ADMIN_MENUS } from "./rbac-shared";

export {
  ADMIN_ROLE_REFRESH_INTERVAL_MS,
  ADMIN_SESSION_ABSOLUTE_TIMEOUT_SECONDS,
  ADMIN_SESSION_IDLE_TIMEOUT_SECONDS,
  ADMIN_SESSION_MAX_AGE_SECONDS,
};

export type AdminJwtToken = {
  id?: string;
  email?: string | null;
  role?: string;
  name?: string | null;
  menus?: string[];
  sessionId?: string | null;
  idleExpiresAt?: number;
  absExpiresAt?: number;
  refreshedAt?: number;
  [key: string]: unknown;
};

export type AdminJwtSessionOps = {
  validateAndTouch: (
    sessionId: string | null | undefined,
    now: number
  ) => Promise<{ valid: true; idleExpiresAt: number; absExpiresAt: number } | { valid: false; reason: string }>;
  rotate: (params: {
    oldSessionId?: string | null;
    userId: string;
    reason: string;
    now: number;
  }) => Promise<{ sessionId: string | null; idleExpiresAt: number; absExpiresAt: number }>;
  revokeAll: (userId: string, reason: string, now: number) => Promise<void>;
};

export type AdminJwtPrisma = {
  user: {
    findUnique: (args: {
      where: { id?: string; email?: string };
      select: {
        id: true;
        email: true;
        name: true;
        role: true;
        adminMenuPermissions: { select: { menu: true } };
      };
    }) => Promise<{
      id: string;
      email: string | null;
      name: string | null;
      role: string;
      adminMenuPermissions: Array<{ menu: string }>;
    } | null>;
  };
};

function normalizeMenuSignature(menus: string[] | undefined): string {
  return [...(menus ?? [])].sort().join("|");
}

/**
 * Refreshes an admin JWT token's `role`, `menus`, and server-side revocable `AdminSession`
 * state. Enforces idle & absolute timeouts, rotates `sessionId` on privilege change, and
 * returns `null` if the session is revoked/expired or the admin user was deleted/demoted.
 */
export async function refreshAdminJwtToken(
  deps: { prisma: AdminJwtPrisma; sessionOps?: AdminJwtSessionOps },
  params: {
    token: AdminJwtToken;
    user?: {
      id?: string;
      email?: string | null;
      name?: string | null;
      role?: string;
      menus?: string[];
      sessionId?: string | null;
      idleExpiresAt?: number;
      absExpiresAt?: number;
    } | null;
    trigger?: string;
    now?: number;
  }
): Promise<AdminJwtToken | null> {
  const now = params.now ?? Date.now();
  const { token, user, trigger } = params;

  if (user) {
    const absExpiresAt =
      typeof user.absExpiresAt === "number"
        ? user.absExpiresAt
        : now + ADMIN_SESSION_ABSOLUTE_TIMEOUT_SECONDS * 1000;
    const idleExpiresAt =
      typeof user.idleExpiresAt === "number"
        ? user.idleExpiresAt
        : Math.min(absExpiresAt, now + ADMIN_SESSION_IDLE_TIMEOUT_SECONDS * 1000);

    return {
      ...token,
      id: user.id,
      email: user.email ?? null,
      role: user.role || "ADMIN",
      name: user.name ?? null,
      menus: Array.isArray(user.menus) && user.menus.length > 0 ? user.menus : [...DEFAULT_ADMIN_MENUS],
      sessionId: user.sessionId ?? null,
      idleExpiresAt,
      absExpiresAt,
      refreshedAt: now,
    };
  }

  if (typeof token.absExpiresAt === "number" && now >= token.absExpiresAt) {
    return null;
  }
  if (typeof token.idleExpiresAt === "number" && now >= token.idleExpiresAt) {
    return null;
  }

  let nextIdleExpiresAt =
    typeof token.absExpiresAt === "number"
      ? Math.min(token.absExpiresAt, now + ADMIN_SESSION_IDLE_TIMEOUT_SECONDS * 1000)
      : now + ADMIN_SESSION_IDLE_TIMEOUT_SECONDS * 1000;
  let nextAbsExpiresAt =
    typeof token.absExpiresAt === "number"
      ? token.absExpiresAt
      : now + ADMIN_SESSION_ABSOLUTE_TIMEOUT_SECONDS * 1000;
  let nextSessionId = token.sessionId ?? null;

  if (deps.sessionOps) {
    const check = await deps.sessionOps.validateAndTouch(token.sessionId, now);
    if (!check.valid) {
      return null;
    }
    nextIdleExpiresAt = check.idleExpiresAt;
    nextAbsExpiresAt = check.absExpiresAt;
  }

  const lastRefreshedAt = typeof token.refreshedAt === "number" ? token.refreshedAt : 0;
  const needsRefresh = trigger === "update" || now - lastRefreshedAt >= ADMIN_ROLE_REFRESH_INTERVAL_MS;
  if (!needsRefresh) {
    return {
      ...token,
      idleExpiresAt: nextIdleExpiresAt,
      absExpiresAt: nextAbsExpiresAt,
    };
  }

  const userId = typeof token.id === "string" && token.id.trim() ? token.id.trim() : null;
  const userEmail = typeof token.email === "string" && token.email.trim() ? token.email.trim().toLowerCase() : null;
  if (!userId && !userEmail) {
    return null;
  }

  const dbUser = await deps.prisma.user.findUnique({
    where: userId ? { id: userId } : { email: userEmail! },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      adminMenuPermissions: { select: { menu: true } },
    },
  });

  if (!dbUser || (dbUser.role !== "ADMIN" && dbUser.role !== "SUPER_ADMIN")) {
    if (deps.sessionOps && userId) {
      await deps.sessionOps.revokeAll(userId, "USER_DEMOTED_OR_DELETED", now);
    }
    return null;
  }

  const menus =
    dbUser.role === "SUPER_ADMIN"
      ? allMenus()
      : dbUser.adminMenuPermissions.map((item) => item.menu);
  const resolvedMenus = menus.length > 0 ? menus : [...DEFAULT_ADMIN_MENUS];

  const privilegeChanged =
    (typeof token.role === "string" && token.role !== dbUser.role) ||
    normalizeMenuSignature(token.menus) !== normalizeMenuSignature(resolvedMenus);

  if (privilegeChanged && deps.sessionOps) {
    const rotated = await deps.sessionOps.rotate({
      oldSessionId: nextSessionId,
      userId: dbUser.id,
      reason: "PRIVILEGE_CHANGED",
      now,
    });
    nextSessionId = rotated.sessionId;
    nextIdleExpiresAt = rotated.idleExpiresAt;
    nextAbsExpiresAt = rotated.absExpiresAt;
  }

  return {
    ...token,
    id: dbUser.id,
    email: dbUser.email,
    name: dbUser.name || dbUser.email,
    role: dbUser.role,
    menus: resolvedMenus,
    sessionId: nextSessionId,
    idleExpiresAt: nextIdleExpiresAt,
    absExpiresAt: nextAbsExpiresAt,
    refreshedAt: now,
  };
}
