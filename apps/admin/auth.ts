import NextAuth, { NextAuthConfig } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import Google from "next-auth/providers/google";
import { prisma } from "@matsrc/db";
import { getTrustedClientIp } from "@matsrc/db/lib/client-ip";
import { adminAuthEdgeConfig } from "@/auth.config";
import {
  isAdminLoginBlocked,
  recordAdminLoginFailure,
  resolveInitialAdminAuthFlags,
  verifyAdminGoogleWorkspaceProfile,
} from "@/lib/admin-auth-hardening";
import { refreshAdminJwtToken, type AdminJwtToken } from "@/lib/admin-jwt";
import {
  createAdminSessionRecord,
  isUnseenAdminDevice,
  revokeAdminSessionById,
  revokeAllAdminSessions,
  rotateAdminSession,
  validateAndTouchAdminSession,
} from "@/lib/admin-session";
import { isBreakGlassAdminEmail } from "@/lib/mfa-constants";
import { allMenus, DEFAULT_ADMIN_MENUS } from "@/lib/rbac-shared";
import { verifyPassword } from "@/lib/password";
import { emitAdminSecurityAlert } from "@/lib/security-alerts";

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

      const user = await prisma.user.findUnique({
        where: { email },
        include: {
          adminCredential: true,
          adminMenuPermissions: true,
          adminPasskeys: { select: { id: true } },
        },
      });

      if (!user?.adminCredential || (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN")) {
        await recordAdminLoginFailure({ email, ip: clientIp });
        return null;
      }

      const isValidPassword = await verifyPassword(password, user.adminCredential.passwordHash);
      if (!isValidPassword) {
        await recordAdminLoginFailure({ email, ip: clientIp });
        return null;
      }

      const now = Date.now();
      const cred = user.adminCredential as {
        mustRotatePassword?: boolean;
        mfaEnrolledAt?: Date | null;
        totpEnabledAt?: Date | null;
      };
      const mfaEnrolled =
        Boolean(cred.mfaEnrolledAt || cred.totpEnabledAt) || (user.adminPasskeys?.length ?? 0) > 0;

      const flags = resolveInitialAdminAuthFlags({
        email: user.email,
        mustRotatePassword: cred.mustRotatePassword,
        mfaEnrolled,
        now,
      });

      const unseenDevice = await isUnseenAdminDevice(prisma as any, {
        userId: user.id,
        ip: clientIp === "unknown" ? null : clientIp,
        userAgent: uaString,
      });

      const sessionInfo = await createAdminSessionRecord(prisma as any, {
        userId: user.id,
        ip: clientIp === "unknown" ? null : clientIp,
        userAgent: uaString,
        mfaVerifiedAt: flags.mfaVerifiedAt,
        now,
      });

      if (unseenDevice) {
        await emitAdminSecurityAlert({
          eventType: "ADMIN_NEW_DEVICE_LOGIN",
          severity: "P1",
          email: user.email,
          ip: clientIp === "unknown" ? null : clientIp,
        });
      }

      const menus =
        user.role === "SUPER_ADMIN"
          ? allMenus()
          : user.adminMenuPermissions.map((item: { menu: string }) => item.menu);

      return {
        id: user.id,
        email: user.email,
        name: user.name || user.email,
        role: user.role,
        menus: menus.length > 0 ? menus : DEFAULT_ADMIN_MENUS,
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

      const dbUser = await prisma.user.findUnique({
        where: { email: verified.email },
        include: {
          adminCredential: true,
          adminMenuPermissions: true,
          adminPasskeys: { select: { id: true } },
        },
      });

      if (!dbUser || (dbUser.role !== "ADMIN" && dbUser.role !== "SUPER_ADMIN")) {
        return false;
      }

      const now = Date.now();
      const cred = dbUser.adminCredential as {
        mustRotatePassword?: boolean;
        mfaEnrolledAt?: Date | null;
        totpEnabledAt?: Date | null;
      } | null;
      const mfaEnrolled =
        Boolean(cred?.mfaEnrolledAt || cred?.totpEnabledAt) || (dbUser.adminPasskeys?.length ?? 0) > 0;
      const flags = resolveInitialAdminAuthFlags({
        email: dbUser.email,
        mustRotatePassword: cred?.mustRotatePassword,
        mfaEnrolled,
        now,
      });
      const sessionInfo = await createAdminSessionRecord(prisma as any, {
        userId: dbUser.id,
        mfaVerifiedAt: flags.mfaVerifiedAt,
        now,
      });

      const menus =
        dbUser.role === "SUPER_ADMIN"
          ? allMenus()
          : dbUser.adminMenuPermissions.map((item: { menu: string }) => item.menu);

      Object.assign(user, {
        id: dbUser.id,
        email: dbUser.email,
        name: dbUser.name || dbUser.email,
        role: dbUser.role,
        menus: menus.length > 0 ? menus : DEFAULT_ADMIN_MENUS,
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
      return (await refreshAdminJwtToken(
        {
          prisma: prisma as any,
          sessionOps: {
            validateAndTouch: (sessionId, now) =>
              validateAndTouchAdminSession(prisma as any, sessionId, now),
            rotate: (params) => rotateAdminSession(prisma as any, params),
            revokeAll: (userId, reason, now) =>
              revokeAllAdminSessions(prisma as any, userId, reason, now),
          },
        },
        {
          token: token as AdminJwtToken,
          user: user as any,
          trigger,
          session: session as any,
        }
      )) as any;
    },
  },
  events: {
    async signOut(message) {
      const token = (message as { token?: AdminJwtToken | null })?.token;
      if (token?.sessionId) {
        await revokeAdminSessionById(prisma as any, token.sessionId, "USER_LOGOUT").catch(() => {});
      }
    },
  },
};

export const { handlers, auth, signIn, signOut } = NextAuth(authConfig);
