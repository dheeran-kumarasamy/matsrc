import type { NextAuthConfig } from "next-auth";
import {
  ADMIN_SESSION_IDLE_TIMEOUT_SECONDS,
  ADMIN_SESSION_MAX_AGE_SECONDS,
} from "./lib/admin-session-constants";
import { shouldUseSecureAdminCookies } from "./lib/csrf";
import { DEFAULT_ADMIN_MENUS } from "./lib/rbac-shared";

const secureCookies = shouldUseSecureAdminCookies();

/**
 * Edge-safe Auth.js configuration shared with `apps/admin/middleware.ts`.
 * Uses host-locked `__Host-` + `HttpOnly` + `Secure` + `SameSite=Strict`
 * session cookies (no `Domain` attribute) and checks idle/absolute expiration.
 */
export const adminAuthEdgeConfig: NextAuthConfig = {
  secret: process.env.NEXTAUTH_SECRET || process.env.AUTH_SECRET,
  pages: {
    signIn: "/sign-in",
    error: "/sign-in",
  },
  session: {
    strategy: "jwt",
    maxAge: ADMIN_SESSION_MAX_AGE_SECONDS,
    updateAge: 60,
  },
  cookies: {
    sessionToken: {
      name: secureCookies ? "__Host-buildohub.admin.session" : "buildohub.admin.session",
      options: {
        httpOnly: true,
        sameSite: "strict",
        path: "/",
        secure: secureCookies,
      },
    },
    callbackUrl: {
      name: secureCookies ? "__Host-buildohub.admin.callback" : "buildohub.admin.callback",
      options: {
        httpOnly: true,
        sameSite: "strict",
        path: "/",
        secure: secureCookies,
      },
    },
    csrfToken: {
      name: secureCookies ? "__Host-buildohub.admin.nextauth-csrf" : "buildohub.admin.nextauth-csrf",
      options: {
        httpOnly: true,
        sameSite: "strict",
        path: "/",
        secure: secureCookies,
      },
    },
    pkceCodeVerifier: {
      name: secureCookies ? "__Host-buildohub.admin.pkce" : "buildohub.admin.pkce",
      options: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: secureCookies,
        maxAge: 60 * 15,
      },
    },
    state: {
      name: secureCookies ? "__Host-buildohub.admin.state" : "buildohub.admin.state",
      options: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: secureCookies,
        maxAge: 60 * 15,
      },
    },
  },
  providers: [],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        const u = user as any;
        token.id = user.id;
        token.email = user.email;
        token.role = u.role || "ADMIN";
        token.name = user.name;
        token.menus = u.menus || DEFAULT_ADMIN_MENUS;
        token.adminRoles = u.adminRoles || [];
        token.sessionId = u.sessionId ?? null;
        token.mfaEnrolled = Boolean(u.mfaEnrolled);
        token.mfaPending = Boolean(u.mfaPending);
        token.mfaVerifiedAt = u.mfaVerifiedAt ?? null;
        token.stepUpVerifiedAt = u.stepUpVerifiedAt ?? null;
        token.mustRotatePassword = Boolean(u.mustRotatePassword);
        token.isBreakGlass = Boolean(u.isBreakGlass);
        token.idleExpiresAt = u.idleExpiresAt;
        token.absExpiresAt = u.absExpiresAt;
        token.refreshedAt = Date.now();
        return token;
      }

      const now = Date.now();
      const absExpiresAt = typeof token.absExpiresAt === "number" ? token.absExpiresAt : null;
      const idleExpiresAt = typeof token.idleExpiresAt === "number" ? token.idleExpiresAt : null;
      if (
        idleExpiresAt !== null &&
        now < idleExpiresAt &&
        (absExpiresAt === null || now < absExpiresAt)
      ) {
        const nextIdle = now + ADMIN_SESSION_IDLE_TIMEOUT_SECONDS * 1000;
        token.idleExpiresAt = absExpiresAt !== null ? Math.min(absExpiresAt, nextIdle) : nextIdle;
      }
      return token;
    },
    async session({ session, token }) {
      const now = Date.now();
      if (!token?.email || (token.role !== "ADMIN" && token.role !== "SUPER_ADMIN")) {
        return { ...session, user: undefined as any };
      }
      if (typeof token.absExpiresAt === "number" && now >= token.absExpiresAt) {
        return { ...session, user: undefined as any };
      }
      if (typeof token.idleExpiresAt === "number" && now >= token.idleExpiresAt) {
        return { ...session, user: undefined as any };
      }
      if (session.user) {
        (session.user as any).id = token.id as string;
        session.user.email = token.email as string;
        (session.user as any).role = token.role as string;
        (session.user as any).menus = (token.menus as string[]) || DEFAULT_ADMIN_MENUS;
        (session.user as any).adminRoles = (token.adminRoles as string[]) || [];
        (session.user as any).sessionId = token.sessionId ?? null;
        (session.user as any).mfaEnrolled = Boolean(token.mfaEnrolled);
        (session.user as any).mfaPending = Boolean(token.mfaPending);
        (session.user as any).mfaVerifiedAt = (token.mfaVerifiedAt as number | null) ?? null;
        (session.user as any).stepUpVerifiedAt = (token.stepUpVerifiedAt as number | null) ?? null;
        (session.user as any).mustRotatePassword = Boolean(token.mustRotatePassword);
        (session.user as any).isBreakGlass = Boolean(token.isBreakGlass);
      }
      return session;
    },
  },
};
