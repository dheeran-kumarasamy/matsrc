import { consumeSlidingWindowRateLimit } from "@matsrc/db/lib/redis-rate-limit";
import { type RateLimitResult } from "@/lib/contact-verification/rate-limit";

const MAX_SEND_CALLS_PER_IP_WINDOW = 20;
const SEND_IP_WINDOW_MS = 15 * 60_000;
const VERIFY_WINDOW_1H_MS = 60 * 60_000;

function readPositiveIntEnv(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

export type OtpRateLimitResult = RateLimitResult;

/** Verify-attempt rate limiting scoped by (identifier, purpose) and client IP, backed by Upstash Redis. */
export async function checkOtpVerifyRateLimit(
  identifier: string,
  purpose: string,
  ip?: string | null,
  now = Date.now()
): Promise<OtpRateLimitResult> {
  const idLimit = readPositiveIntEnv("OTP_VERIFY_LIMIT_IDENTIFIER_1H", 15);
  const ipLimit = readPositiveIntEnv("OTP_VERIFY_LIMIT_IP_1H", 50);

  const idRes = await consumeSlidingWindowRateLimit({
    key: `web:otp:verify-id:${purpose}:${identifier.trim().toLowerCase()}`,
    limit: idLimit,
    windowMs: VERIFY_WINDOW_1H_MS,
    now,
    failClosedOnOutage: true,
  });
  if (!idRes.allowed) {
    return { allowed: false, unavailable: idRes.unavailable, remaining: idRes.remaining, retryAfterMs: idRes.retryAfterMs };
  }

  const ipTracker = ip?.trim() || "unknown";
  const ipRes = await consumeSlidingWindowRateLimit({
    key: `web:otp:verify-ip:${ipTracker}`,
    limit: ipLimit,
    windowMs: VERIFY_WINDOW_1H_MS,
    now,
    failClosedOnOutage: true,
  });
  return {
    allowed: ipRes.allowed,
    unavailable: ipRes.unavailable,
    remaining: Math.min(idRes.remaining, ipRes.remaining),
    retryAfterMs: Math.max(idRes.retryAfterMs, ipRes.retryAfterMs),
  };
}

/**
 * Distributed per-IP send-rate throttle (supplementary to the durable,
 * per-scope limit enforced inside issueOtpChallenge()). Backed by Upstash Redis.
 */
export async function checkOtpSendRateLimit(ip: string | null, now = Date.now()): Promise<OtpRateLimitResult> {
  const tracker = ip?.trim() || "unknown";

  const { allowed, unavailable, remaining, retryAfterMs } = await consumeSlidingWindowRateLimit({
    key: `web:otp:send-ip:${tracker}`,
    limit: MAX_SEND_CALLS_PER_IP_WINDOW,
    windowMs: SEND_IP_WINDOW_MS,
    now,
    failClosedOnOutage: true,
  });
  return { allowed, unavailable, remaining, retryAfterMs };
}
