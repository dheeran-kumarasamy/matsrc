import { consumeSlidingWindowRateLimit, resetMemoryRateLimitStore } from "@matsrc/db/lib/redis-rate-limit";

// Distributed rate limiting (Upstash Redis via `@matsrc/db`, with bounded
// in-memory fallback for local dev/tests) for OTP verification ATTEMPTS on the
// /profile change-email/change-phone flow and login OTP verification.

export const MAX_VERIFY_CALLS_PER_WINDOW = 10;
export const VERIFY_RATE_LIMIT_WINDOW_MS = 5 * 60_000;

export type RateLimitResult = {
  allowed: boolean;
  unavailable?: boolean;
  remaining: number;
  retryAfterMs: number;
};

function key(userId: string, channel: string): string {
  return `verify:${channel}:${userId}`;
}

/** Records a verify-attempt call and reports whether it is allowed. */
export async function checkVerifyRateLimit(
  userId: string,
  channel: string,
  now = Date.now()
): Promise<RateLimitResult> {
  const { allowed, unavailable, remaining, retryAfterMs } = await consumeSlidingWindowRateLimit({
    key: key(userId, channel),
    limit: MAX_VERIFY_CALLS_PER_WINDOW,
    windowMs: VERIFY_RATE_LIMIT_WINDOW_MS,
    now,
    failClosedOnOutage: true,
  });
  return { allowed, unavailable, remaining, retryAfterMs };
}

/** Test helper — clears in-memory fallback buckets. */
export function resetVerifyRateLimits(): void {
  resetMemoryRateLimitStore();
}
