import { consumeSlidingWindowRateLimit, resetMemoryRateLimitStore } from "@matsrc/db/lib/redis-rate-limit";

// Distributed per-user rate limiting (Upstash Redis via `@matsrc/db` with
// bounded memory fallback for local dev/tests) for the sourcing endpoint (§20).

/** Max sourcing messages per user per window. */
export const MAX_MESSAGES_PER_WINDOW = 12;

/** Sliding window length. */
export const RATE_LIMIT_WINDOW_MS = 60_000;

export type RateLimitResult = {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
};

/**
 * Records an attempt for `userId` and reports whether it is allowed.
 */
export async function checkRateLimit(userId: string, now = Date.now()): Promise<RateLimitResult> {
  const { allowed, remaining, retryAfterMs } = await consumeSlidingWindowRateLimit({
    key: `web:sourcing:${userId}`,
    limit: MAX_MESSAGES_PER_WINDOW,
    windowMs: RATE_LIMIT_WINDOW_MS,
    now,
  });
  return { allowed, remaining, retryAfterMs };
}

/** Test helper — clears in-memory fallback buckets. */
export function resetRateLimits(): void {
  resetMemoryRateLimitStore();
}
