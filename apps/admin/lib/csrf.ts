import type { HeaderLike } from "@matsrc/db/lib/client-ip";
import { getAllowedAdminHosts, normalizeAdminHostname } from "./host-lockdown";

export const ADMIN_CSRF_COOKIE_HTTPS = "__Host-buildohub.admin.csrf-token";
export const ADMIN_CSRF_COOKIE_DEV = "buildohub.admin.csrf-token";
export const ADMIN_CSRF_HEADER = "x-csrf-token";

function readHeader(headers: HeaderLike, name: string): string | null {
  if (!headers) return null;
  if (typeof (headers as Headers).get === "function") {
    return (headers as Headers).get(name);
  }
  const map = headers as Record<string, string | string[] | undefined>;
  const val = map[name.toLowerCase()] ?? map[name];
  if (Array.isArray(val)) return val[0] ?? null;
  return typeof val === "string" ? val : null;
}

export function shouldUseSecureAdminCookies(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    env.VERCEL_ENV === "production" ||
    env.VERCEL_ENV === "preview" ||
    env.NODE_ENV === "production" ||
    Boolean(env.NEXTAUTH_URL?.startsWith("https://"))
  );
}

export function getAdminCsrfCookieName(useHostPrefix: boolean): string {
  return useHostPrefix ? ADMIN_CSRF_COOKIE_HTTPS : ADMIN_CSRF_COOKIE_DEV;
}

export function isMutatingHttpMethod(method: string): boolean {
  const m = method.toUpperCase();
  return m === "POST" || m === "PUT" || m === "PATCH" || m === "DELETE";
}

export function isCsrfExemptPath(pathname: string): boolean {
  return pathname.startsWith("/api/auth") || pathname === "/api/csp-report";
}

export function constantTimeEqualStrings(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Verifies Origin header on state-changing admin requests.
 * Accepts exact allowlisted host origins (HTTPS in prod/preview, HTTP localhost only in local non-Vercel dev/test).
 */
export function isAllowedAdminOrigin(
  headers: HeaderLike,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const rawOrigin = readHeader(headers, "origin");
  if (!rawOrigin) {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawOrigin.trim());
  } catch {
    return false;
  }

  const originHost = normalizeAdminHostname(parsed.hostname);
  if (!originHost) return false;

  const isLocalNonVercel = env.NODE_ENV !== "production" && env.VERCEL !== "1" && !env.VERCEL_ENV;
  if (parsed.protocol !== "https:") {
    if (!isLocalNonVercel || parsed.protocol !== "http:") {
      return false;
    }
  }

  const allowPreviewVercel =
    env.VERCEL_ENV === "preview" && env.ADMIN_ALLOW_PREVIEW_HOSTS === "true";
  if (originHost.endsWith(".vercel.app")) {
    return allowPreviewVercel;
  }

  const allowedHosts = getAllowedAdminHosts(env);
  return allowedHosts.has(originHost);
}

export function verifyCsrfDoubleSubmit(params: {
  headers: HeaderLike;
  cookieValue: string | null | undefined;
}): boolean {
  const headerToken = readHeader(params.headers, ADMIN_CSRF_HEADER)?.trim() ?? "";
  const cookieToken = params.cookieValue?.trim() ?? "";

  if (headerToken.length < 16 || cookieToken.length < 16) {
    return false;
  }

  return constantTimeEqualStrings(headerToken, cookieToken);
}

