import type { NextAuthConfig } from "next-auth";
import { ADMIN_SESSION_MAX_AGE_SECONDS } from "@/lib/admin-jwt";
import { DEFAULT_ADMIN_MENUS } from "@/lib/rbac-shared";

/**
 * Edge-safe Auth.js configuration shared with `apps/admin/middleware.ts`.
 * Node-only credential verification & periodic DB role/menu refresh live in
 * `apps/admin/auth.ts` so Edge Middleware never pulls Prisma or Node crypto.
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
    updateAge: 5 * 60,
  },
  providers: [],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id;
        token.email = user.email;
        token.role = (user as any).role || "ADMIN";
        token.name = user.name;
        token.menus = (user as any).menus || DEFAULT_ADMIN_MENUS;
        token.refreshedAt = Date.now();
      }
      return token;
    },
    async session({ session, token }) {
      if (!token?.email || (token.role !== "ADMIN" && token.role !== "SUPER_ADMIN")) {
        return { ...session, user: undefined as any };
      }
      if (session.user) {
        (session.user as any).id = token.id as string;
        session.user.email = token.email as string;
        (session.user as any).role = token.role as string;
        (session.user as any).menus = (token.menus as string[]) || DEFAULT_ADMIN_MENUS;
      }
      return session;
    },
  },
};

