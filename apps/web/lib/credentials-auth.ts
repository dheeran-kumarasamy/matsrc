import { verifyAndConsumeOtpLoginToken } from "@matsrc/db";
import { prisma } from "@/lib/builder-db";

export type AuthorizedPortalUser = {
  id: string;
  email: string;
  name: string;
  role: "BUILDER";
  image: null;
};

/**
 * Authorizes NextAuth Credentials login ONLY from a short-lived, single-use
 * DB-backed HMAC token issued by `/api/auth/verify-otp`.
 * Any direct `email` / `role` / `name` credential fields are completely ignored.
 */
export async function authorizeBuilderCredentials(
  credentials: Record<string, unknown> | undefined | null
): Promise<AuthorizedPortalUser | null> {
  const loginToken = typeof credentials?.loginToken === "string" ? credentials.loginToken.trim() : "";
  if (!loginToken) {
    return null;
  }

  const verified = await verifyAndConsumeOtpLoginToken(prisma as any, {
    token: loginToken,
    expectedPortal: "web",
  });
  if (!verified) {
    return null;
  }

  return {
    id: verified.id,
    email: verified.email,
    name: verified.name || "",
    role: "BUILDER",
    image: null,
  };
}

