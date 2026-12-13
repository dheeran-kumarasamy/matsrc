import type Redis from "ioredis";
import { randomUUID } from "crypto";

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

type MemoryBucket = { timestamps: number[] };
type MemoryFixedBucket = { totalHits: number; expiresAt: number };
type MemoryIdempEntry = { value: unknown; expiresAt: number };

const MAX_MEMORY_KEYS = 5000;
const memorySlidingBuckets = new Map<string, MemoryBucket>();
const memoryFixedBuckets = new Map<string, MemoryFixedBucket>();
const memoryIdempotency = new Map<string, MemoryIdempEntry>();

let cachedRedisClient: Redis | null | undefined;
let cachedRedisUrl: string | undefined;
let warnedMissingRedisInProd = false;

function isPlaceholderRedisValue(val: string | undefined): boolean {
  if (!val) return true;
  const trimmed = val.trim();
  if (!trimmed) return true;
  if (trimmed.includes("xxx.upstash.io") || trimmed.includes("default:xxx@") || trimmed === "xxx") {
    return true;
  }
  return false;
}

function getUpstashRestConfig(env: NodeJS.ProcessEnv = process.env): { url: string; token: string } | null {
  const url = env.UPSTASH_REDIS_REST_URL?.trim();
  const token = env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (isPlaceholderRedisValue(url) || isPlaceholderRedisValue(token)) {
    return null;
  }
  try {
    const parsed = new URL(url!);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return { url: url!.replace(/\/$/, ""), token: token! };
  } catch {
    return null;
  }
}

function getRedisUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.REDIS_URL?.trim();
  if (isPlaceholderRedisValue(raw)) return null;
  try {
    const parsed = new URL(raw!);
    if (parsed.protocol !== "redis:" && parsed.protocol !== "rediss:") return null;
    return raw!;
  } catch {
    return null;
  }
}

async function getIoRedisClient(env: NodeJS.ProcessEnv = process.env): Promise<Redis | null> {
  const url = getRedisUrl(env);
  if (!url) return null;

  if (cachedRedisClient && cachedRedisUrl === url) {
    return cachedRedisClient;
  }

  if (cachedRedisClient) {
    cachedRedisClient.disconnect();
    cachedRedisClient = null;
  }

  const parsed = new URL(url);
  const needsTls = parsed.protocol === "rediss:" || parsed.hostname.endsWith(".upstash.io");
  type RedisConstructor = new (url: string, options?: Record<string, unknown>) => Redis;
  const mod = (await import("ioredis")) as unknown as { default?: RedisConstructor };
  const RedisCtor = (typeof mod.default === "function" ? mod.default : mod) as unknown as RedisConstructor;
  const client = new RedisCtor(url, {
    maxRetriesPerRequest: 1,
    connectTimeout: 2000,
    enableOfflineQueue: false,
    lazyConnect: false,
    ...(needsTls ? { tls: {} } : {}),
  });
  client.on("error", () => {
    // Fail gracefully to fallback without crashing serverless functions.
  });

  cachedRedisClient = client;
  cachedRedisUrl = url;
  return client;
}

function maybeWarnIfNoRedis(env: NodeJS.ProcessEnv = process.env): void {
  const isProd = env.VERCEL_ENV === "production" || (env.NODE_ENV === "production" && env.VERCEL_ENV !== "preview");
  if (isProd && !warnedMissingRedisInProd) {
    warnedMissingRedisInProd = true;
    console.warn("[rate-limit] Neither REDIS_URL nor UPSTASH_REDIS_REST_URL/TOKEN is configured; falling back to per-instance memory.");
  }
}

async function runUpstashRestPipeline(
  rest: { url: string; token: string },
  commands: Array<Array<string | number>>
): Promise<Array<{ result?: unknown; error?: string }>> {
  const response = await fetch(`${rest.url}/pipeline`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${rest.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(commands),
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error(`Upstash REST error: ${response.status}`);
  }
  return (await response.json()) as Array<{ result?: unknown; error?: string }>;
}

/**
 * Distributed sliding-window rate limit backed by Upstash Redis (`UPSTASH_REDIS_REST_URL`+`TOKEN`
 * or `REDIS_URL`), with bounded per-instance memory fallback for local dev/tests.
 */
export async function consumeSlidingWindowRateLimit(params: {
  key: string;
  limit: number;
  windowMs: number;
  now?: number;
  env?: NodeJS.ProcessEnv;
}): Promise<RateLimitCheckResult> {
  const now = params.now ?? Date.now();
  const env = params.env ?? process.env;
  const windowStart = now - params.windowMs;
  const redisKey = `rl:sw:${params.key}`;
  const member = `${now}:${randomUUID()}`;

  const rest = getUpstashRestConfig(env);
  if (rest) {
    try {
      const results = await runUpstashRestPipeline(rest, [
        ["ZREMRANGEBYSCORE", redisKey, 0, windowStart],
        ["ZADD", redisKey, now, member],
        ["PEXPIRE", redisKey, params.windowMs],
        ["ZCARD", redisKey],
        ["ZRANGE", redisKey, 0, 0, "WITHSCORES"],
      ]);
      const count = Number(results[3]?.result ?? 0);
      if (count > params.limit) {
        await runUpstashRestPipeline(rest, [["ZREM", redisKey, member]]).catch(() => {});
        const range = Array.isArray(results[4]?.result) ? (results[4].result as string[]) : [];
        const oldestScore = Number(range[1] ?? now);
        return {
          allowed: false,
          remaining: 0,
          retryAfterMs: Math.max(0, oldestScore + params.windowMs - now),
          backend: "redis",
        };
      }
      return {
        allowed: true,
        remaining: Math.max(0, params.limit - count),
        retryAfterMs: 0,
        backend: "redis",
      };
    } catch {
      // Fall back safely on transient Redis network error
    }
  }

  const redis = await getIoRedisClient(env);
  if (redis) {
    try {
      const pipeline = redis.multi();
      pipeline.zremrangebyscore(redisKey, 0, windowStart);
      pipeline.zadd(redisKey, now, member);
      pipeline.pexpire(redisKey, params.windowMs);
      pipeline.zcard(redisKey);
      pipeline.zrange(redisKey, 0, 0, "WITHSCORES");
      const results = await pipeline.exec();
      if (results) {
        const count = Number(results[3]?.[1] ?? 0);
        if (count > params.limit) {
          redis.zrem(redisKey, member).catch(() => {});
          const range = Array.isArray(results[4]?.[1]) ? (results[4][1] as string[]) : [];
          const oldestScore = Number(range[1] ?? now);
          return {
            allowed: false,
            remaining: 0,
            retryAfterMs: Math.max(0, oldestScore + params.windowMs - now),
            backend: "redis",
          };
        }
        return {
          allowed: true,
          remaining: Math.max(0, params.limit - count),
          retryAfterMs: 0,
          backend: "redis",
        };
      }
    } catch {
      // Fall back safely on transient Redis error
    }
  } else if (!rest) {
    maybeWarnIfNoRedis(env);
  }

  if (memorySlidingBuckets.size > MAX_MEMORY_KEYS) {
    memorySlidingBuckets.clear();
  }
  const bucket = memorySlidingBuckets.get(redisKey) ?? { timestamps: [] };
  const recent = bucket.timestamps.filter((t) => t > windowStart);

  if (recent.length >= params.limit) {
    memorySlidingBuckets.set(redisKey, { timestamps: recent });
    const oldest = Math.min(...recent);
    return {
      allowed: false,
      remaining: 0,
      retryAfterMs: Math.max(0, oldest + params.windowMs - now),
      backend: "memory",
    };
  }

  recent.push(now);
  memorySlidingBuckets.set(redisKey, { timestamps: recent });
  return {
    allowed: true,
    remaining: Math.max(0, params.limit - recent.length),
    retryAfterMs: 0,
    backend: "memory",
  };
}

/**
 * Distributed fixed-window counter backed by Upstash Redis (for `@nestjs/throttler` storage).
 */
export async function incrementFixedWindowCounter(
  key: string,
  ttlMs: number,
  env: NodeJS.ProcessEnv = process.env
): Promise<FixedWindowResult> {
  const now = Date.now();
  const safeTtlMs = Math.max(1000, ttlMs);
  const redisKey = `rl:fw:${key}`;

  const rest = getUpstashRestConfig(env);
  if (rest) {
    try {
      const results = await runUpstashRestPipeline(rest, [
        ["INCR", redisKey],
        ["PTTL", redisKey],
      ]);
      const totalHits = Number(results[0]?.result ?? 1);
      let pttl = Number(results[1]?.result ?? -1);
      if (totalHits === 1 || pttl < 0) {
        await runUpstashRestPipeline(rest, [["PEXPIRE", redisKey, safeTtlMs]]).catch(() => {});
        pttl = safeTtlMs;
      }
      return { totalHits, timeToExpireMs: Math.max(0, pttl), backend: "redis" };
    } catch {
      // fallback below
    }
  }

  const redis = await getIoRedisClient(env);
  if (redis) {
    try {
      const totalHits = await redis.incr(redisKey);
      let pttl = await redis.pttl(redisKey);
      if (totalHits === 1 || pttl < 0) {
        await redis.pexpire(redisKey, safeTtlMs);
        pttl = safeTtlMs;
      }
      return { totalHits, timeToExpireMs: Math.max(0, pttl), backend: "redis" };
    } catch {
      // fallback below
    }
  }

  if (memoryFixedBuckets.size > MAX_MEMORY_KEYS) {
    memoryFixedBuckets.clear();
  }
  const existing = memoryFixedBuckets.get(redisKey);
  if (!existing || existing.expiresAt <= now) {
    const created = { totalHits: 1, expiresAt: now + safeTtlMs };
    memoryFixedBuckets.set(redisKey, created);
    return { totalHits: 1, timeToExpireMs: safeTtlMs, backend: "memory" };
  }

  existing.totalHits += 1;
  return {
    totalHits: existing.totalHits,
    timeToExpireMs: Math.max(0, existing.expiresAt - now),
    backend: "memory",
  };
}

/**
 * Runs an idempotent operation backed by Upstash Redis when configured (falling back
 * to bounded local memory when Redis is unavailable).
 */
export async function runWithDistributedIdempotency<T>(
  key: string,
  ttlMs: number,
  fn: () => Promise<T>,
  env: NodeJS.ProcessEnv = process.env
): Promise<T> {
  const redisKey = `idemp:${key}`;
  const safeTtlMs = Math.max(1000, ttlMs);

  const rest = getUpstashRestConfig(env);
  if (rest) {
    try {
      const getRes = await runUpstashRestPipeline(rest, [["GET", redisKey]]);
      const raw = getRes[0]?.result;
      if (typeof raw === "string") {
        return JSON.parse(raw) as T;
      }
      const value = await fn();
      await runUpstashRestPipeline(rest, [
        ["SET", redisKey, JSON.stringify(value === undefined ? null : value), "PX", safeTtlMs],
      ]).catch(() => {});
      return value;
    } catch {
      // fall through
    }
  }

  const redis = await getIoRedisClient(env);
  if (redis) {
    try {
      const cached = await redis.get(redisKey);
      if (cached !== null) {
        return JSON.parse(cached) as T;
      }
      const value = await fn();
      await redis.set(redisKey, JSON.stringify(value === undefined ? null : value), "PX", safeTtlMs).catch(() => {});
      return value;
    } catch {
      // fall through
    }
  }

  const now = Date.now();
  for (const [k, entry] of memoryIdempotency) {
    if (entry.expiresAt < now) memoryIdempotency.delete(k);
  }
  const existing = memoryIdempotency.get(redisKey);
  if (existing) {
    return existing.value as T;
  }

  const value = await fn();
  memoryIdempotency.set(redisKey, { value, expiresAt: now + safeTtlMs });
  return value;
}

export function resetMemoryRateLimitStore(): void {
  memorySlidingBuckets.clear();
  memoryFixedBuckets.clear();
  memoryIdempotency.clear();
}

