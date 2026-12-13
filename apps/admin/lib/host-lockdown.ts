import type { HeaderLike } from "@matsrc/db/lib/client-ip";

const DEFAULT_PROD_ADMIN_HOSTS = ["admin.buildohub.in"];
const LOCAL_DEV_ADMIN_HOSTS = ["localhost", "127.0.0.1", "[::1]", "::1"];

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

/** Extracts a lowercased hostname without port or trailing dot from a Host header. */
export function normalizeAdminHostname(rawHost: string | null | undefined): string | null {
  if (!rawHost || typeof rawHost !== "string") return null;
  const trimmed = rawHost.split(",")[0].trim().toLowerCase();
  if (!trimmed || /[\s/\\]/.test(trimmed)) return null;

  // Handle IPv6 bracket notation e.g. [::1]:3000
  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]");
    if (closeIdx === -1) return null;
    return trimmed.slice(0, closeIdx + 1);
  }

  const colonIdx = trimmed.indexOf(":");
  const withoutPort = colonIdx === -1 ? trimmed : trimmed.slice(0, colonIdx);
  const cleaned = withoutPort.replace(/\.+$/, "");
  return cleaned || null;
}

export function getAllowedAdminHosts(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const configured = (env.ADMIN_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((h) => normalizeAdminHostname(h))
    .filter((h): h is string => Boolean(h));

  const hosts = configured.length > 0 ? configured : [...DEFAULT_PROD_ADMIN_HOSTS];

  const isLocalNonVercel =
    env.NODE_ENV !== "production" && env.VERCEL !== "1" && !env.VERCEL_ENV;
  if (isLocalNonVercel) {
    for (const h of LOCAL_DEV_ADMIN_HOSTS) {
      hosts.push(h);
    }
  }

  return new Set(hosts);
}

/**
 * Enforces strict Host / X-Forwarded-Host allowlisting for `apps/admin`.
 * Blocks `*.vercel.app` and arbitrary/unknown hosts in production so admin routes
 * are only ever served on `admin.buildohub.in` (unless preview opt-in is active
 * exclusively inside `VERCEL_ENV === "preview"`).
 */
export function isAllowedAdminHost(
  headers: HeaderLike,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (env.ADMIN_HOST_LOCKDOWN === "false") {
    return true;
  }

  const hostHeader = readHeader(headers, "host");
  const forwardedHostHeader = readHeader(headers, "x-forwarded-host");

  const normalizedHost = normalizeAdminHostname(hostHeader);
  const normalizedForwarded = normalizeAdminHostname(forwardedHostHeader);

  if (!normalizedHost && !normalizedForwarded) {
    return false;
  }

  const candidates = [normalizedHost, normalizedForwarded].filter((h): h is string => Boolean(h));
  const allowed = getAllowedAdminHosts(env);
  const allowPreviewVercelHost =
    env.VERCEL_ENV === "preview" && env.ADMIN_ALLOW_PREVIEW_HOSTS === "true";

  for (const candidate of candidates) {
    if (candidate.endsWith(".vercel.app")) {
      if (allowPreviewVercelHost) {
        continue;
      }
      return false;
    }
    if (!allowed.has(candidate)) {
      return false;
    }
  }

  return true;
}

/**
 * Resolves the external request origin from already-validated request headers so
 * middleware redirects never fall back to a stale NEXTAUTH_URL / *.vercel.app host.
 */
export function getValidatedAdminOrigin(
  headers: HeaderLike,
  fallbackUrl: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  const rawHost = (readHeader(headers, "x-forwarded-host") || readHeader(headers, "host") || "")
    .split(",")[0]
    .trim();
  const normalized = normalizeAdminHostname(rawHost);

  if (rawHost && normalized && isAllowedAdminHost(headers, env)) {
    const rawProto = (readHeader(headers, "x-forwarded-proto") || "").split(",")[0].trim().toLowerCase();
    const isLocal = normalized === "localhost" || normalized === "127.0.0.1" || normalized === "[::1]";
    const proto = rawProto === "http" && isLocal ? "http" : "https";
    return `${proto}://${rawHost}`;
  }

  return new URL(fallbackUrl).origin;
}

export function buildAdminCspHeaders(params: {
  nonce: string;
  isDev: boolean;
  isPreview: boolean;
  mode?: string;
}): {
  csp: string;
  cspReportOnly: string | null;
} {
  const { nonce, isDev, isPreview, mode } = params;
  const upgrade = isDev ? [] : ["upgrade-insecure-requests"];

  const strictDirectives = [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}${isPreview ? " https://vercel.live" : ""}`,
    `style-src 'self' 'nonce-${nonce}' https://fonts.googleapis.com${isPreview ? " https://vercel.live" : ""}`,
    `font-src 'self' data: https://fonts.gstatic.com${isPreview ? " https://vercel.live https://assets.vercel.com" : ""}`,
    `img-src 'self' data: blob: https://matsrc-docs.s3.ap-south-1.amazonaws.com${isPreview ? " https://vercel.live https://vercel.com" : ""}`,
    `connect-src 'self' https://matsrc-docs.s3.ap-south-1.amazonaws.com${isPreview ? " https://vercel.live wss://ws-us3.pusher.com" : ""}`,
    `frame-src ${isPreview ? "https://vercel.live" : "'none'"}`,
    "form-action 'self'",
    "report-uri /api/csp-report",
    ...upgrade,
  ].join("; ");

  if (mode === "enforce") {
    return {
      csp: strictDirectives,
      cspReportOnly: null,
    };
  }

  // Transitional CSP (`ADMIN_CSP_MODE` != "enforce"):
  // Keep current functional CSP active while emitting strict nonce-based CSP as Report-Only.
  const enforcingSafeBase = [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}${isPreview ? " https://vercel.live" : ""}`,
    `style-src 'self' 'unsafe-inline' https://fonts.googleapis.com${isPreview ? " https://vercel.live" : ""}`,
    `font-src 'self' data: https://fonts.gstatic.com${isPreview ? " https://vercel.live https://assets.vercel.com" : ""}`,
    `img-src 'self' data: blob: https://matsrc-docs.s3.ap-south-1.amazonaws.com${isPreview ? " https://vercel.live https://vercel.com" : ""}`,
    `connect-src 'self' https://matsrc-docs.s3.ap-south-1.amazonaws.com${isPreview ? " https://vercel.live wss://ws-us3.pusher.com" : ""}`,
    `frame-src ${isPreview ? "https://vercel.live" : "'none'"}`,
    "form-action 'self'",
    ...upgrade,
  ].join("; ");

  return {
    csp: enforcingSafeBase,
    cspReportOnly: strictDirectives,
  };
}

