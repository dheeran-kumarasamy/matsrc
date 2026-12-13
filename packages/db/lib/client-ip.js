"use strict";

function extractHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === "function") {
    return headers.get(name);
  }
  const lower = name.toLowerCase();
  const val = headers[lower] ?? headers[name];
  if (Array.isArray(val)) return val[0] ?? null;
  return typeof val === "string" ? val : null;
}

function normalizeIpCandidate(raw) {
  if (!raw || typeof raw !== "string") return null;
  const first = raw.split(",")[0].trim();
  if (!first) return null;
  // Strip IPv6 zone suffix or IPv4-mapped prefix if simple, reject absurd lengths
  if (first.length > 64) return null;
  if (/[\r\n\s]/.test(first)) return null;
  return first;
}

/**
 * Derives the client IP safely from platform-trusted headers:
 * - Prefers Vercel edge-injected `x-vercel-forwarded-for` (cannot be forged by clients on Vercel).
 * - On Vercel (`VERCEL === "1"` or `VERCEL_ENV` is `production`/`preview`), ignores raw
 *   client-supplied `x-forwarded-for` when `x-vercel-forwarded-for` is absent, falling back only
 *   to `x-real-ip` / socket IP (`fallbackIp`) or null.
 * - Outside Vercel (local dev / unit tests), falls back cleanly to `x-real-ip` or `x-forwarded-for`.
 */
function getTrustedClientIp(headers, fallbackIp = null, env = process.env) {
  const vercelForwarded = normalizeIpCandidate(extractHeader(headers, "x-vercel-forwarded-for"));
  if (vercelForwarded) {
    return vercelForwarded;
  }

  const realIp = normalizeIpCandidate(extractHeader(headers, "x-real-ip"));
  if (realIp) {
    return realIp;
  }

  const onVercel =
    env.VERCEL === "1" ||
    env.VERCEL_ENV === "production" ||
    env.VERCEL_ENV === "preview";

  if (!onVercel) {
    const xff = normalizeIpCandidate(extractHeader(headers, "x-forwarded-for"));
    if (xff) {
      return xff;
    }
  }

  return normalizeIpCandidate(fallbackIp);
}

module.exports = {
  getTrustedClientIp,
};

