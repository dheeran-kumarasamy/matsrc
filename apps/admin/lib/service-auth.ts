import "server-only";
import {
  buildServiceAuthHeaders,
  getServiceAssertionSecret,
  getServiceKeySecret,
  signServiceUserAssertion,
  type ServiceUserIdentity,
} from "@matsrc/db";

export type { ServiceUserIdentity };

export function getAdminServiceSecret(): string {
  const secret = getServiceKeySecret("admin");
  if (!secret) {
    throw new Error("ADMIN_SERVICE_SECRET (or INTERNAL_SERVICE_KEY) is not configured");
  }
  return secret;
}

export function getAdminAssertionSecret(): string {
  const secret = getServiceAssertionSecret("admin");
  if (!secret) {
    throw new Error("ADMIN_ASSERTION_SECRET (or IDENTITY_ASSERTION_SECRET) is not configured");
  }
  return secret;
}

export function signAdminUserAssertion(
  user: ServiceUserIdentity,
  options?: { expiresInSeconds?: number; secret?: string }
): string {
  return signServiceUserAssertion("admin", user, options);
}

export function getAdminServiceHeaders(user?: ServiceUserIdentity | null): Record<string, string> {
  if (!user?.email) {
    throw new Error("Admin user identity with email is required to build signed service headers");
  }
  return buildServiceAuthHeaders("admin", user);
}

export function getAdminServerHeaders(user: ServiceUserIdentity): Record<string, string> {
  return getAdminServiceHeaders(user);
}
