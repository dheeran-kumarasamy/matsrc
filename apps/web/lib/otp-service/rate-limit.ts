import { consumeSlidingWindowRateLimit } from "@matsrc/db/lib/redis-rate-limit";
import { checkVerifyRateLimit, type RateLimitResult } from "@/lib/contact-verification/rate-limit";

const MAX_SEND_CALLS_PER_IP_WINDOW = 20;
const SEND_IP_WINDOW_MS = 15 * 60_000;

export type OtpRateLimitResult = RateLimitResult;

/** Verify-attempt rate limiting, scoped by (identifier, purpose), backed by Upstash Redis. */
export async function checkOtpVerifyRateLimit(identifier: string, purpose: string): Promise<OtpRateLimitResult> {
  return checkVerifyRateLimit(identifier, `web:${purpose}`);
}

/**
 * Distributed per-IP send-rate throttle (supplementary to the durable,
 * per-scope limit enforced inside issueOtpChallenge()). Backed by Upstash Redis.
 */
export async function checkOtpSendRateLimit(ip: string | null, now = Date.now()): Promise<OtpRateLimitResult> {
  if (!ip) {
    return { allowed: true, remaining: MAX_SEND_CALLS_PER_IP_WINDOW, retryAfterMs: 0 };
  }

  const { allowed, remaining, retryAfterMs } = await consumeSlidingWindowRateLimit({
    key: `web:otp:send-ip:${ip}`,
    limit: MAX_SEND_CALLS_PER_IP_WINDOW,
    windowMs: SEND_IP_WINDOW_MS,
    now,
  });
  return { allowed, remaining, retryAfterMs };
}
