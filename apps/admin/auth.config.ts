import type { NextAuthConfig } from "next-auth";
import { DEFAULT_ADMIN_MENUS } from "@/lib/rbac-shared";

/**
 * Edge-safe Auth.js configuration shared with `apps/admin/middleware.ts`.
 * Node-only credential verification (`@matsrc/db`, `@/lib/password`) lives in
 * `apps/admin/auth.ts` so Edge Middleware never pulls Prisma or Node crypto.
 */
export const adminAuthEdgeConfig: NextAuthConfig = {
  secret: process.env.NEXTAUTH_SECRET || process.env.AUTH_SECRET,
  pages: {
    signIn: "/sign-in",
    error: "/sign-in",
  },
  session: { strategy: "jwt" },
  providers: [],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id;
        token.email = user.email;
        token.role = (user as any).role || "ADMIN";
        token.name = user.name;
        token.menus = (user as any).menus || DEFAULT_ADMIN_MENUS;
      }
      return token;
    },
    async session({ session, token }) {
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

