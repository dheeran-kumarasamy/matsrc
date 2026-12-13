import { allMenus, DEFAULT_ADMIN_MENUS } from "./rbac-shared";

export const ADMIN_SESSION_MAX_AGE_SECONDS = 4 * 60 * 60; // 4 hours
export const ADMIN_ROLE_REFRESH_INTERVAL_MS = 60 * 1000; // 60 seconds

export type AdminJwtToken = {
  id?: string;
  email?: string | null;
  role?: string;
  name?: string | null;
  menus?: string[];
  refreshedAt?: number;
  [key: string]: unknown;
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

/**
 * Refreshes an admin JWT token's `role` and `menus` directly from PostgreSQL on
 * login, explicit session update, or whenever `ADMIN_ROLE_REFRESH_INTERVAL_MS`
 * has elapsed. Returns `null` if the admin user was deleted or demoted below
 * ADMIN/SUPER_ADMIN so stale elevated sessions are invalidated immediately.
 */
export async function refreshAdminJwtToken(
  deps: { prisma: AdminJwtPrisma },
  params: {
    token: AdminJwtToken;
    user?: {
      id?: string;
      email?: string | null;
      name?: string | null;
      role?: string;
      menus?: string[];
    } | null;
    trigger?: string;
    now?: number;
  }
): Promise<AdminJwtToken | null> {
  const now = params.now ?? Date.now();
  const { token, user, trigger } = params;

  if (user) {
    return {
      ...token,
      id: user.id,
      email: user.email ?? null,
      role: user.role || "ADMIN",
      name: user.name ?? null,
      menus: Array.isArray(user.menus) && user.menus.length > 0 ? user.menus : [...DEFAULT_ADMIN_MENUS],
      refreshedAt: now,
    };
  }

  const lastRefreshedAt = typeof token.refreshedAt === "number" ? token.refreshedAt : 0;
  const needsRefresh = trigger === "update" || now - lastRefreshedAt >= ADMIN_ROLE_REFRESH_INTERVAL_MS;
  if (!needsRefresh) {
    return token;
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
    return null;
  }

  const menus =
    dbUser.role === "SUPER_ADMIN"
      ? allMenus()
      : dbUser.adminMenuPermissions.map((item) => item.menu);

  return {
    ...token,
    id: dbUser.id,
    email: dbUser.email,
    name: dbUser.name || dbUser.email,
    role: dbUser.role,
    menus: menus.length > 0 ? menus : [...DEFAULT_ADMIN_MENUS],
    refreshedAt: now,
  };
}

