import NextAuth, { NextAuthConfig } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import Google from "next-auth/providers/google";
import { getTrustedClientIp } from "@matsrc/db/lib/client-ip";
import { adminAuthEdgeConfig } from "@/auth.config";
import {
  isAdminLoginBlocked,
  recordAdminLoginFailure,
  resolveInitialAdminAuthFlags,
  verifyAdminGoogleWorkspaceProfile,
} from "@/lib/admin-auth-hardening";
import { refreshAdminJwtToken, type AdminJwtPrisma, type AdminJwtSessionOps, type AdminJwtToken } from "@/lib/admin-jwt";
import { getAdminAbsoluteTimeoutMs, getAdminIdleTimeoutMs } from "@/lib/admin-session";
import { callAdminInternalApi } from "@/lib/internal-api";
import { isBreakGlassAdminEmail } from "@/lib/mfa-constants";
import { emitAdminSecurityAlert } from "@/lib/security-alerts";

type InternalUserSummary = {
  id: string;
  email: string;
  name: string;
  role: string;
  menus: string[];
  adminRoles?: string[];
  mustRotatePassword?: boolean;
  mfaEnrolled?: boolean;
};

const apiAdminJwtPrisma: AdminJwtPrisma = {
  user: {
    findUnique: async ({ where }) => {
      const res = await callAdminInternalApi<{ user: InternalUserSummary | null }>(
        "/admin/internal-auth/refresh-user",
        { method: "POST", body: { userId: where.id, email: where.email } }
      );
      if (!res.ok || !res.data?.user) return null;
      const u = res.data.user;
      return {
        id: u.id,
        email: u.email,
        name: u.name,
        role: u.role,
        adminMenuPermissions: (u.menus || []).map((menu) => ({ menu })),
        adminRoles: u.adminRoles ?? [],
        adminCredential: {
          mustRotatePassword: Boolean(u.mustRotatePassword),
          mfaEnrolledAt: u.mfaEnrolled ? new Date() : null,
          totpEnabledAt: u.mfaEnrolled ? new Date() : null,
        },
        adminPasskeys: u.mfaEnrolled ? [{ id: "enrolled" }] : [],
      };
    },
  },
};

const apiAdminSessionOps: AdminJwtSessionOps = {
  validateAndTouch: async (sessionId, now) => {
    const res = await callAdminInternalApi<{
      valid: boolean;
      reason?: string;
      idleExpiresAt?: number;
      absExpiresAt?: number;
      mfaVerifiedAt?: number | null;
      lastStepUpAt?: number | null;
    }>("/admin/internal-auth/sessions/validate-touch", {
      method: "POST",
      body: { sessionId, now },
    });
    if (!res.ok) {
      if (process.env.ADMIN_REVOCABLE_SESSIONS === "true") {
        return { valid: false, reason: "Session validation service unavailable" };
      }
      return {
        valid: true,
        idleExpiresAt: now + getAdminIdleTimeoutMs(),
        absExpiresAt: now + getAdminAbsoluteTimeoutMs(),
        mfaVerifiedAt: null,
        lastStepUpAt: null,
      };
    }
    if (!res.data.valid) {
      return { valid: false, reason: res.data.reason || "Session invalid" };
    }
    return {
      valid: true,
      idleExpiresAt: res.data.idleExpiresAt ?? now + getAdminIdleTimeoutMs(),
      absExpiresAt: res.data.absExpiresAt ?? now + getAdminAbsoluteTimeoutMs(),
      mfaVerifiedAt: res.data.mfaVerifiedAt ?? null,
      lastStepUpAt: res.data.lastStepUpAt ?? null,
    };
  },
  rotate: async (params) => {
    const res = await callAdminInternalApi<{
      sessionId: string | null;
      idleExpiresAt: number;
      absExpiresAt: number;
    }>("/admin/internal-auth/sessions/rotate", {
      method: "POST",
      body: params,
    });
    if (!res.ok) {
      const now = params.now;
      return {
        sessionId: params.oldSessionId ?? null,
        idleExpiresAt: now + getAdminIdleTimeoutMs(),
        absExpiresAt: now + getAdminAbsoluteTimeoutMs(),
      };
    }
    return res.data;
  },
  revokeAll: async (userId, reason, now) => {
    await callAdminInternalApi("/admin/internal-auth/sessions/revoke-all", {
      method: "POST",
      body: { userId, reason, now },
    }).catch(() => {});
  },
};

const googleClientId = process.env.GOOGLE_ADMIN_CLIENT_ID?.trim();
const googleClientSecret = process.env.GOOGLE_ADMIN_CLIENT_SECRET?.trim();

const providers: NextAuthConfig["providers"] = [
  Credentials({
    credentials: {
      email: { label: "Email", type: "email" },
      password: { label: "Password", type: "password" },
    },
    async authorize(credentials, req) {
      const email = String(credentials?.email || "").trim().toLowerCase();
      const password = String(credentials?.password || "");
      if (!email || !password) return null;

      const headers = (req as any)?.headers;
      const clientIp = getTrustedClientIp(headers) ?? "unknown";
      const userAgent =
        typeof headers?.get === "function"
          ? headers.get("user-agent")
          : headers?.["user-agent"] ?? null;
      const uaString = typeof userAgent === "string" ? userAgent : null;

      if (isBreakGlassAdminEmail(email)) {
        await emitAdminSecurityAlert({
          eventType: "ADMIN_BREAKGLASS_LOGIN_ATTEMPT",
          severity: "P0",
          email,
          ip: clientIp === "unknown" ? null : clientIp,
        });
      }

      const rateCheck = await isAdminLoginBlocked({ email, ip: clientIp });
      if (rateCheck.blocked) {
        return null;
      }

      const authRes = await callAdminInternalApi<{ ok: boolean; user?: InternalUserSummary }>(
        "/admin/internal-auth/verify-credentials",
        { method: "POST", body: { email, password } }
      );

      if (!authRes.ok || !authRes.data?.ok || !authRes.data.user) {
        await recordAdminLoginFailure({ email, ip: clientIp });
        return null;
      }

      const user = authRes.data.user;
      const now = Date.now();
      const flags = resolveInitialAdminAuthFlags({
        email: user.email,
        mustRotatePassword: user.mustRotatePassword,
        mfaEnrolled: Boolean(user.mfaEnrolled),
        now,
      });

      const sessRes = await callAdminInternalApi<{
        sessionId: string | null;
        idleExpiresAt: number;
        absExpiresAt: number;
        unseenDevice: boolean;
      }>("/admin/internal-auth/sessions/create", {
        method: "POST",
        body: {
          userId: user.id,
          ip: clientIp === "unknown" ? null : clientIp,
          userAgent: uaString,
          mfaVerifiedAt: flags.mfaVerifiedAt,
          now,
        },
      });

      const sessionInfo = sessRes.ok
        ? sessRes.data
        : {
            sessionId: null,
            idleExpiresAt: now + getAdminIdleTimeoutMs(),
            absExpiresAt: now + getAdminAbsoluteTimeoutMs(),
            unseenDevice: false,
          };

      if (sessionInfo.unseenDevice) {
        await emitAdminSecurityAlert({
          eventType: "ADMIN_NEW_DEVICE_LOGIN",
          severity: "P1",
          email: user.email,
          ip: clientIp === "unknown" ? null : clientIp,
        });
      }

      return {
        id: user.id,
        email: user.email,
        name: user.name || user.email,
        role: user.role,
        menus: user.menus,
        adminRoles: user.adminRoles ?? [],
        sessionId: sessionInfo.sessionId,
        mfaEnrolled: flags.mfaEnrolled,
        mfaPending: flags.mfaPending,
        mfaVerifiedAt: flags.mfaVerifiedAt,
        stepUpVerifiedAt: null,
        mustRotatePassword: flags.mustRotatePassword,
        isBreakGlass: flags.isBreakGlass,
        idleExpiresAt: sessionInfo.idleExpiresAt,
        absExpiresAt: sessionInfo.absExpiresAt,
        image: null,
      } as any;
    },
  }),
];

if (googleClientId && googleClientSecret) {
  providers.push(
    Google({
      clientId: googleClientId,
      clientSecret: googleClientSecret,
      allowDangerousEmailAccountLinking: false,
      authorization: {
        params: {
          prompt: "select_account",
          hd: process.env.GOOGLE_WORKSPACE_ALLOWED_DOMAIN?.trim() || "buildohub.in",
        },
      },
    })
  );
}

export const authConfig: NextAuthConfig = {
  ...adminAuthEdgeConfig,
  providers,
  callbacks: {
    ...adminAuthEdgeConfig.callbacks,
    async signIn({ user, account, profile }) {
      if (account?.provider !== "google") {
        return true;
      }

      const verified = verifyAdminGoogleWorkspaceProfile({
        profile: profile as { email?: string; email_verified?: boolean; hd?: string } | null,
        allowedDomain: process.env.GOOGLE_WORKSPACE_ALLOWED_DOMAIN,
      });
      if (!verified.ok) {
        return false;
      }

      const lookupRes = await callAdminInternalApi<{ ok: boolean; user?: InternalUserSummary }>(
        "/admin/internal-auth/google-lookup",
        { method: "POST", body: { email: verified.email } }
      );

      if (!lookupRes.ok || !lookupRes.data?.ok || !lookupRes.data.user) {
        return false;
      }

      const dbUser = lookupRes.data.user;
      const now = Date.now();
      const flags = resolveInitialAdminAuthFlags({
        email: dbUser.email,
        mustRotatePassword: dbUser.mustRotatePassword,
        mfaEnrolled: Boolean(dbUser.mfaEnrolled),
        now,
      });

      const sessRes = await callAdminInternalApi<{
        sessionId: string | null;
        idleExpiresAt: number;
        absExpiresAt: number;
      }>("/admin/internal-auth/sessions/create", {
        method: "POST",
        body: { userId: dbUser.id, mfaVerifiedAt: flags.mfaVerifiedAt, now },
      });

      const sessionInfo = sessRes.ok
        ? sessRes.data
        : {
            sessionId: null,
            idleExpiresAt: now + getAdminIdleTimeoutMs(),
            absExpiresAt: now + getAdminAbsoluteTimeoutMs(),
          };

      Object.assign(user, {
        id: dbUser.id,
        email: dbUser.email,
        name: dbUser.name || dbUser.email,
        role: dbUser.role,
        menus: dbUser.menus,
        adminRoles: dbUser.adminRoles ?? [],
        sessionId: sessionInfo.sessionId,
        mfaEnrolled: flags.mfaEnrolled,
        mfaPending: flags.mfaPending,
        mfaVerifiedAt: flags.mfaVerifiedAt,
        stepUpVerifiedAt: null,
        mustRotatePassword: flags.mustRotatePassword,
        isBreakGlass: flags.isBreakGlass,
        idleExpiresAt: sessionInfo.idleExpiresAt,
        absExpiresAt: sessionInfo.absExpiresAt,
      });

      return true;
    },
    async jwt({ token, user, trigger, session }) {
      const sessionOpsForRequest: AdminJwtSessionOps = {
        validateAndTouch: apiAdminSessionOps.validateAndTouch,
        // Never revoke & rotate AdminSession inside passive SSR / API reads where NextAuth
        // cannot persist a new Set-Cookie header back to the browser; only explicit
        // client-driven session updates (`trigger === "update"`) rotate the cookie + DB row.
        rotate:
          trigger === "update"
            ? apiAdminSessionOps.rotate
            : async ({ oldSessionId, now }) => ({
                sessionId: oldSessionId ?? null,
                idleExpiresAt: now + getAdminIdleTimeoutMs(),
                absExpiresAt: now + getAdminAbsoluteTimeoutMs(),
              }),
        revokeAll: apiAdminSessionOps.revokeAll,
      };
      return (await refreshAdminJwtToken(
        { prisma: apiAdminJwtPrisma, sessionOps: sessionOpsForRequest },
        { token: token as AdminJwtToken, user: user as any, trigger, session: session as any }
      )) as any;
    },
  },
  events: {
    async signOut(message) {
      const token = (message as { token?: AdminJwtToken | null })?.token;
      if (token?.sessionId) {
        await callAdminInternalApi("/admin/internal-auth/sessions/revoke", {
          method: "POST",
          body: { sessionId: token.sessionId, reason: "USER_LOGOUT" },
        }).catch(() => {});
      }
    },
  },
};

export const { handlers, auth, signIn, signOut } = NextAuth(authConfig);
