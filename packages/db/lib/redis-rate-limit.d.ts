export type RateLimitCheckResult = {
  allowed: boolean;
  unavailable?: boolean;
  remaining: number;
  retryAfterMs: number;
  backend: "redis" | "memory" | "unavailable";
};

export type FixedWindowResult = {
  totalHits: number;
  timeToExpireMs: number;
  unavailable?: boolean;
  backend: "redis" | "memory" | "unavailable";
};

export function consumeSlidingWindowRateLimit(params: {
  key: string;
  limit: number;
  windowMs: number;
  now?: number;
  env?: NodeJS.ProcessEnv;
  failClosedOnOutage?: boolean;
}): Promise<RateLimitCheckResult>;

export function incrementFixedWindowCounter(
  key: string,
  ttlMs: number,
  env?: NodeJS.ProcessEnv,
  options?: { failClosedOnOutage?: boolean }
): Promise<FixedWindowResult>;

export function getFixedWindowCount(
  key: string,
  env?: NodeJS.ProcessEnv,
  options?: { failClosedOnOutage?: boolean }
): Promise<FixedWindowResult>;

export function resetFixedWindowCounter(key: string, env?: NodeJS.ProcessEnv): Promise<void>;

export function runWithDistributedIdempotency<T>(
  key: string,
  ttlMs: number,
  fn: () => Promise<T>,
  env?: NodeJS.ProcessEnv
): Promise<T>;

export function resetMemoryRateLimitStore(): void;
