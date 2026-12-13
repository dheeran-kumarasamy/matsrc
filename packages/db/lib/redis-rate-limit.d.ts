export type RateLimitCheckResult = {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
  backend: "redis" | "memory";
};

export type FixedWindowResult = {
  totalHits: number;
  timeToExpireMs: number;
  backend: "redis" | "memory";
};

export function consumeSlidingWindowRateLimit(params: {
  key: string;
  limit: number;
  windowMs: number;
  now?: number;
  env?: NodeJS.ProcessEnv;
}): Promise<RateLimitCheckResult>;

export function incrementFixedWindowCounter(
  key: string,
  ttlMs: number,
  env?: NodeJS.ProcessEnv
): Promise<FixedWindowResult>;

export function runWithDistributedIdempotency<T>(
  key: string,
  ttlMs: number,
  fn: () => Promise<T>,
  env?: NodeJS.ProcessEnv
): Promise<T>;

export function resetMemoryRateLimitStore(): void;

