import NextAuth from "next-auth";
import type { NextAuthConfig, Session } from "next-auth";
import type { JWT } from "next-auth/jwt";
import Google from "next-auth/providers/google";
import Credentials from "next-auth/providers/credentials";
import { resolveSupplierGoogleSignIn } from "@/lib/google-identity";

const configuredAuthSecret = (() => {
  const candidate = (process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET || "").trim();
  if (!candidate || candidate === "your-secret-key") {
    return undefined;
  }
  return candidate;
})();

export const authConfig: NextAuthConfig = {
  secret: configuredAuthSecret,
  pages: {
    signIn: "/sign-in",
    error: "/sign-in",
  },
  callbacks: {
    async signIn({ user, account }) {
      // Only the Google OAuth path reaches this branch with a populated
      // `account` of type "oauth" — the Credentials provider (OTP login,
      // below) never triggers this callback with an `account.provider`
      // other than "credentials", so this block only ever runs for real
      // Google sign-ins.
      if (account?.provider === "google") {
        // Unified Account Identity (critical security fix from the audit):
        // the Google identity key is the STABLE Google OAuth subject
        // (account.providerAccountId / "sub"), NEVER the Google email —
        // the previous implementation upserted purely on `user.email`,
        // which meant ANY Google account whose email happened to match an
        // existing User's email was silently treated as that same User,
        // with no verification that the Google-account holder actually
        // owned that account. That unsafe email-only linking path is
        // removed entirely; `allowDangerousEmailAccountLinking` below is
        // now inert for identity-resolution purposes because the extracted
        // resolveSupplierGoogleSignIn() (lib/google-identity.ts) never
        // relies on email-based matching to decide ownership.
        const result = await resolveSupplierGoogleSignIn(user, account);
        if (!result.allow) {
          return result.redirectTo ?? false;
        }
      }
      return true;
    },
    async jwt({ token, user, trigger }): Promise<JWT> {
      if (user) {
        token.id = user.id;
        token.email = user.email;
        token.role = (user as any).role || "SUPPLIER";
        token.phone = (user as any).phone;
        token.name = user.name;
      }
      if (trigger === "update" && typeof token.id === "string" && token.id.trim()) {
        const { prisma } = await import("@matsrc/db");
        const dbUser = await prisma.user.findUnique({
          where: { id: token.id },
          select: { id: true, email: true, name: true, phone: true, role: true },
        });
        if (dbUser && dbUser.role === "SUPPLIER" && dbUser.email) {
          token.id = dbUser.id;
          token.email = dbUser.email;
          token.name = dbUser.name;
          token.phone = dbUser.phone;
          token.role = dbUser.role;
        }
      }
      return token;
    },
    async session({ session, token }): Promise<Session> {
      if (session.user) {
        session.user.id = token.id as string;
        session.user.email = token.email as string;
        (session.user as any).role = token.role as string;
        (session.user as any).phone = token.phone as string;
      }
      return session;
    },
  },
  providers: [
    // UNCHANGED: Google provider, config, and the signIn()/jwt()/session()
    // callbacks above are exactly as they were before this change — the new
    // OTP login path (Credentials provider below) is additive only.
    Google({
      clientId: process.env.GOOGLE_CLIENT_ID || "",
      clientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
      allowDangerousEmailAccountLinking: false,
      // Without this, Google silently reuses the browser's existing Google
      // session and signs the user straight into whichever account was last
      // active, never showing the account chooser — surprising when a
      // supplier has multiple Google accounts (e.g. personal + business).
      // `select_account` forces Google's account-chooser screen on every
      // sign-in attempt, even if the browser already has an active Google
      // session. Mirrors the identical fix in apps/web/auth.ts.
      authorization: {
        params: { prompt: "select_account" },
      },
    }),
    // Supplier OTP login (WhatsApp primary / email fallback): /api/auth/verify-otp
    // issues a short-lived (60s), single-use, DB-tracked HMAC token after
    // verifying the OTP against OtpChallenge. Credentials authorize() accepts
    // ONLY that loginToken (ignoring any raw email parameter) and atomically
    // consumes it in Postgres so direct /api/auth/callback/credentials attacks
    // with a victim's email always fail.
    Credentials({
      credentials: {
        loginToken: { label: "Login Token", type: "text" },
      },
      async authorize(credentials: any) {
        const { authorizeSupplierCredentials } = await import("@/lib/credentials-auth");
        return authorizeSupplierCredentials(credentials);
      },
    }),
  ],
};

export const { auth, handlers, signIn, signOut } = NextAuth(authConfig);
