import { prisma, verifyAndConsumeOtpLoginToken } from "@matsrc/db";

export type AuthorizedSupplierUser = {
  id: string;
  email: string;
  name: string;
  role: "SUPPLIER";
  image: null;
};

/**
 * Authorizes NextAuth Credentials login ONLY from a short-lived, single-use
 * DB-backed HMAC token issued by `/api/auth/verify-otp`.
 * Any direct `email` / `role` / `name` credential fields are completely ignored.
 */
export async function authorizeSupplierCredentials(
  credentials: Record<string, unknown> | undefined | null
): Promise<AuthorizedSupplierUser | null> {
  const loginToken = typeof credentials?.loginToken === "string" ? credentials.loginToken.trim() : "";
  if (!loginToken) {
    return null;
  }

  const verified = await verifyAndConsumeOtpLoginToken(prisma as any, {
    token: loginToken,
    expectedPortal: "supplier",
  });
  if (!verified) {
    return null;
  }

  return {
    id: verified.id,
    email: verified.email,
    name: verified.name || "",
    role: "SUPPLIER",
    image: null,
  };
}

