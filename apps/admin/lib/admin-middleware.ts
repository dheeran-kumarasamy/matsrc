export type AdminSessionUser = {
  email?: string | null;
  role?: string | null;
};

export type AdminMiddlewareDecision =
  | { action: "allow" }
  | { action: "json"; status: 401 | 403; message: string }
  | { action: "redirect"; pathname: string; callbackUrl?: string };

/**
 * Pure access-control evaluator for `apps/admin/middleware.ts`.
 * Rejects unauthenticated callers and any non-ADMIN / non-SUPER_ADMIN session
 * across both page routes and `/api/admin/*` endpoints.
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

  const hasEmail = !!user?.email?.trim();
  const role = (user?.role ?? "").trim().toUpperCase();
  const isAdminRole = role === "ADMIN" || role === "SUPER_ADMIN";
  const isApiRoute = pathname.startsWith("/api/");

  if (pathname === "/sign-in") {
    if (hasEmail && isAdminRole) {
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

  return { action: "allow" };
}

