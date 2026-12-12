import { prisma, resolveOrLinkIdentity, detectCrossIdentityConflict, resolveCrossRoleSafeEmail } from "@matsrc/db";

// Unified Account Identity — Buyer Google sign-in resolution, extracted out
// of apps/web/auth.ts's `signIn` callback into a plain, NextAuth-
// independent function so it can be unit-tested directly (the `next-auth`
// package's NextAuth() factory cannot be imported cleanly in this repo's
// Vitest environment). Mirrors apps/supplier/lib/google-identity.ts
// exactly, adapted to role=BUILDER.
//
// See packages/db/lib/identity-resolution.ts for the full identity-model
// rationale (stable Google `sub` as the identity key, never the email;
// never silently merging two distinct Users).
export type GoogleSignInResult =
  | { allow: true }
  | { allow: false; redirectTo?: string };

export async function resolveBuilderGoogleSignIn(
  googleUser: { id?: string; email?: string | null; name?: string | null; role?: string },
  googleAccount: { providerAccountId?: string | null } | null | undefined
): Promise<GoogleSignInResult> {
  if (!googleAccount?.providerAccountId || !googleUser.email) {
    return { allow: false };
  }

  const scope = {
    provider: "GOOGLE" as const,
    providerIdentifier: googleAccount.providerAccountId,
    role: "BUILDER" as const,
  };

  // CRITICAL: `User.email` is globally unique across BOTH portals/roles —
  // an email match might actually belong to a SUPPLIER, not a BUILDER
  // (portal/role isolation).
  const emailMatch = await prisma.user.findUnique({ where: { email: googleUser.email } });
  const emailCandidate = emailMatch?.role === "BUILDER" ? emailMatch : null;

  const conflict = await detectCrossIdentityConflict(prisma as any, scope, emailCandidate?.id ?? null);
  if (conflict) {
    return { allow: false, redirectTo: `/auth/login?error=${conflict.code}` };
  }

  let createdUser: { id: string; email: string | null; name: string | null; role: string } | null = null;
  const resolved = await resolveOrLinkIdentity(prisma as any, scope, {
    candidateUserId: emailCandidate?.id ?? null,
    createUser: async () => {
      const safeEmail = await resolveCrossRoleSafeEmail(prisma as any, googleUser.email as string, "BUILDER");
      const created = await prisma.user.create({
        data: {
          email: safeEmail,
          name: googleUser.name ?? null,
          role: "BUILDER",
        },
      });
      createdUser = {
        id: created.id,
        email: created.email ?? safeEmail,
        name: created.name ?? googleUser.name ?? null,
        role: created.role ?? "BUILDER",
      };
      return { id: created.id };
    },
  });

  // Sync the resolved Postgres User's id/email/role back onto NextAuth's
  // `user` object so cross-role disambiguated (`+builder`) or pre-linked
  // accounts never mint a JWT cookie with a mismatched raw Google email.
  let dbUser: { id: string; email: string | null; name: string | null; role: string } | null =
    createdUser ??
    (emailCandidate && emailCandidate.id === resolved?.userId
      ? {
          id: emailCandidate.id,
          email: emailCandidate.email ?? googleUser.email,
          name: emailCandidate.name ?? googleUser.name ?? null,
          role: emailCandidate.role ?? "BUILDER",
        }
      : null);

  if (!dbUser && resolved?.userId) {
    const fetched = await prisma.user.findUnique({
      where: { id: resolved.userId },
      select: { id: true, email: true, name: true, role: true },
    });
    if (fetched) {
      dbUser = {
        id: fetched.id,
        email: fetched.email ?? null,
        name: fetched.name ?? null,
        role: fetched.role ?? "BUILDER",
      };
    }
  }

  if (dbUser) {
    googleUser.id = dbUser.id;
    if (dbUser.email) {
      googleUser.email = dbUser.email;
    }
    if (dbUser.name !== undefined && dbUser.name !== null) {
      googleUser.name = dbUser.name;
    }
    googleUser.role = dbUser.role;
  }

  return { allow: true };
}
