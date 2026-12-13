export type AdminSessionUser = {
  email?: string | null;
  role?: string | null;
  mfaEnrolled?: boolean;
  mfaPending?: boolean;
  mustRotatePassword?: boolean;
};

export type AdminMiddlewareDecision =
  | { action: "allow" }
  | { action: "json"; status: 401 | 403; message: string; code?: string }
  | { action: "redirect"; pathname: string; callbackUrl?: string };

const MFA_ALLOWED_UI_PATHS = new Set(["/mfa/setup", "/mfa/verify", "/forbidden", "/sign-in"]);

function isMfaAllowedApiPath(pathname: string): boolean {
  return (
    pathname.startsWith("/api/auth") ||
    pathname.startsWith("/api/admin/mfa/") ||
    pathname === "/api/admin/auth/step-up"
  );
}

/**
 * Pure access-control evaluator for `apps/admin/middleware.ts`.
 * Rejects unauthenticated callers and any non-ADMIN / non-SUPER_ADMIN session
 * across both page routes and `/api/admin/*` endpoints, and gates sessions
 * requiring password rotation or MFA verification.
 */
export function evaluateAdminRequest(
  pathname: string,
  user: AdminSessionUser | null | undefined,
  method = "GET"
): AdminMiddlewareDecision {
  if (pathname.startsWith("/api/auth")) {
    return { action: "allow" };
  }

  if (pathname === "/api/csp-report" && method.toUpperCase() === "POST") {
    return { action: "allow" };
  }

  if (pathname === "/invite/accept" || pathname === "/api/admin/invites/accept") {
    return { action: "allow" };
  }

  const hasEmail = !!user?.email?.trim();
  const role = (user?.role ?? "").trim().toUpperCase();
  const isAdminRole = role === "ADMIN" || role === "SUPER_ADMIN";
  const isApiRoute = pathname.startsWith("/api/");

  if (pathname === "/sign-in") {
    if (hasEmail && isAdminRole) {
      if (user?.mustRotatePassword) {
        return { action: "redirect", pathname: "/change-password" };
      }
      if (user?.mfaPending) {
        return { action: "redirect", pathname: user.mfaEnrolled ? "/mfa/verify" : "/mfa/setup" };
      }
      return { action: "redirect", pathname: "/" };
    }
    return { action: "allow" };
  }

  if (!hasEmail) {
    if (isApiRoute) {
      return { action: "json", status: 401, message: "Unauthorized" };
    }
    return {
      action: "redirect",
      pathname: "/sign-in",
      callbackUrl: pathname !== "/" ? pathname : undefined,
    };
  }

  if (!isAdminRole) {
    if (isApiRoute) {
      return { action: "json", status: 403, message: "Forbidden" };
    }
    if (pathname === "/forbidden") {
      return { action: "allow" };
    }
    return { action: "redirect", pathname: "/forbidden" };
  }

  if (user?.mustRotatePassword) {
    if (isApiRoute) {
      if (pathname === "/api/admin/auth/change-password" || pathname.startsWith("/api/auth")) {
        return { action: "allow" };
      }
      return {
        action: "json",
        status: 403,
        message: "Password rotation required before continuing",
        code: "PASSWORD_ROTATION_REQUIRED",
      };
    }
    if (pathname === "/change-password" || pathname === "/forbidden") {
      return { action: "allow" };
    }
    return { action: "redirect", pathname: "/change-password" };
  }

  if (user?.mfaPending) {
    if (isApiRoute) {
      if (isMfaAllowedApiPath(pathname)) {
        return { action: "allow" };
      }
      return {
        action: "json",
        status: 403,
        message: "MFA verification required",
        code: "MFA_REQUIRED",
      };
    }
    if (MFA_ALLOWED_UI_PATHS.has(pathname)) {
      return { action: "allow" };
    }
    return {
      action: "redirect",
      pathname: user.mfaEnrolled ? "/mfa/verify" : "/mfa/setup",
    };
  }

  return { action: "allow" };
}

