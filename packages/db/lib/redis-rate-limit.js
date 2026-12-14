"use strict";

const { randomUUID } = require("crypto");

const MAX_MEMORY_KEYS = 5000;
const memorySlidingBuckets = new Map();
const memoryFixedBuckets = new Map();
const memoryIdempotency = new Map();

let cachedRedisClient;
let cachedRedisUrl;
let warnedMissingRedisInProd = false;

function isPlaceholderRedisValue(val) {
  if (!val) return true;
  const trimmed = String(val).trim();
  if (!trimmed) return true;
  if (trimmed.includes("xxx.upstash.io") || trimmed.includes("default:xxx@") || trimmed === "xxx") {
    return true;
  }
  return false;
}

function getUpstashRestConfig(env = process.env) {
  const url = env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_URL.trim();
  const token = env.UPSTASH_REDIS_REST_TOKEN && env.UPSTASH_REDIS_REST_TOKEN.trim();
  if (isPlaceholderRedisValue(url) || isPlaceholderRedisValue(token)) {
    return null;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return { url: url.replace(/\/$/, ""), token };
  } catch {
    return null;
  }
}

function getRedisUrl(env = process.env) {
  const raw = env.REDIS_URL && env.REDIS_URL.trim();
  if (isPlaceholderRedisValue(raw)) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "redis:" && parsed.protocol !== "rediss:") return null;
    return raw;
  } catch {
    return null;
  }
}

async function getIoRedisClient(env = process.env) {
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
  const mod = require("ioredis");
  const RedisCtor = typeof mod.default === "function" ? mod.default : mod;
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

function isProductionRateLimitEnv(env = process.env) {
  return env.VERCEL_ENV === "production" || (env.NODE_ENV === "production" && env.VERCEL_ENV !== "preview");
}

function shouldFailClosed(failClosedOnOutage, env = process.env) {
  if (!failClosedOnOutage) return false;
  if (env.RATE_LIMIT_FAIL_CLOSED !== "true") return false;
  return isProductionRateLimitEnv(env);
}

function evictOldestIfFull(map, maxKeys = MAX_MEMORY_KEYS) {
  while (map.size >= maxKeys) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

function maybeWarnIfNoRedis(env = process.env) {
  if (isProductionRateLimitEnv(env) && !warnedMissingRedisInProd) {
    warnedMissingRedisInProd = true;
    console.warn("[rate-limit] Neither REDIS_URL nor UPSTASH_REDIS_REST_URL/TOKEN is configured; falling back to per-instance memory.");
  }
}

async function runUpstashRestPipeline(rest, commands) {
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
  return await response.json();
}

/**
 * Distributed sliding-window rate limit backed by Upstash Redis (`UPSTASH_REDIS_REST_URL`+`TOKEN`
 * or `REDIS_URL`), with bounded per-instance memory fallback for local dev/tests.
 */
async function consumeSlidingWindowRateLimit(params) {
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
      const count = Number(results[3] && results[3].result !== undefined ? results[3].result : 0);
      if (count > params.limit) {
        await runUpstashRestPipeline(rest, [["ZREM", redisKey, member]]).catch(() => {});
        const range = Array.isArray(results[4] && results[4].result) ? results[4].result : [];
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
        const count = Number(results[3] && results[3][1] !== undefined ? results[3][1] : 0);
        if (count > params.limit) {
          redis.zrem(redisKey, member).catch(() => {});
          const range = Array.isArray(results[4] && results[4][1]) ? results[4][1] : [];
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

  if (shouldFailClosed(params.failClosedOnOutage, env)) {
    return {
      allowed: false,
      unavailable: true,
      remaining: 0,
      retryAfterMs: 60_000,
      backend: "unavailable",
    };
  }

  evictOldestIfFull(memorySlidingBuckets);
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
async function incrementFixedWindowCounter(key, ttlMs, env = process.env, options = {}) {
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
      const totalHits = Number(results[0] && results[0].result !== undefined ? results[0].result : 1);
      let pttl = Number(results[1] && results[1].result !== undefined ? results[1].result : -1);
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
  } else if (!rest) {
    maybeWarnIfNoRedis(env);
  }

  if (shouldFailClosed(options.failClosedOnOutage, env)) {
    return {
      totalHits: 0,
      timeToExpireMs: 60_000,
      unavailable: true,
      backend: "unavailable",
    };
  }

  evictOldestIfFull(memoryFixedBuckets);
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
async function runWithDistributedIdempotency(key, ttlMs, fn, env = process.env) {
  const redisKey = `idemp:${key}`;
  const safeTtlMs = Math.max(1000, ttlMs);

  const rest = getUpstashRestConfig(env);
  if (rest) {
    try {
      const getRes = await runUpstashRestPipeline(rest, [["GET", redisKey]]);
      const raw = getRes[0] && getRes[0].result;
      if (typeof raw === "string") {
        return JSON.parse(raw);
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
        return JSON.parse(cached);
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
    return existing.value;
  }

  const value = await fn();
  memoryIdempotency.set(redisKey, { value, expiresAt: now + safeTtlMs });
  return value;
}

function resetMemoryRateLimitStore() {
  memorySlidingBuckets.clear();
  memoryFixedBuckets.clear();
  memoryIdempotency.clear();
}

async function getFixedWindowCount(key, env = process.env, options = {}) {
  const redisKey = `rl:fw:${key}`;
  const now = Date.now();

  const rest = getUpstashRestConfig(env);
  if (rest) {
    try {
      const results = await runUpstashRestPipeline(rest, [
        ["GET", redisKey],
        ["PTTL", redisKey],
      ]);
      const raw = results[0] && results[0].result;
      const totalHits = raw ? Number(raw) : 0;
      const pttl = Number(results[1] && results[1].result !== undefined ? results[1].result : 0);
      return {
        totalHits: Number.isFinite(totalHits) ? totalHits : 0,
        timeToExpireMs: Math.max(0, Number.isFinite(pttl) ? pttl : 0),
        backend: "redis",
      };
    } catch {
      // fall through
    }
  }

  const redis = await getIoRedisClient(env);
  if (redis) {
    try {
      const raw = await redis.get(redisKey);
      const pttl = raw !== null ? await redis.pttl(redisKey) : 0;
      const totalHits = raw ? Number(raw) : 0;
      return {
        totalHits: Number.isFinite(totalHits) ? totalHits : 0,
        timeToExpireMs: Math.max(0, Number.isFinite(pttl) ? pttl : 0),
        backend: "redis",
      };
    } catch {
      // fall through
    }
  } else if (!rest) {
    maybeWarnIfNoRedis(env);
  }

  if (shouldFailClosed(options.failClosedOnOutage, env)) {
    return {
      totalHits: 0,
      timeToExpireMs: 60_000,
      unavailable: true,
      backend: "unavailable",
    };
  }

  const existing = memoryFixedBuckets.get(redisKey);
  if (!existing || existing.expiresAt <= now) {
    return { totalHits: 0, timeToExpireMs: 0, backend: "memory" };
  }
  return {
    totalHits: existing.totalHits,
    timeToExpireMs: Math.max(0, existing.expiresAt - now),
    backend: "memory",
  };
}

async function resetFixedWindowCounter(key, env = process.env) {
  const redisKey = `rl:fw:${key}`;
  memoryFixedBuckets.delete(redisKey);

  const rest = getUpstashRestConfig(env);
  if (rest) {
    try {
      await runUpstashRestPipeline(rest, [["DEL", redisKey]]);
      return;
    } catch {
      // ignore
    }
  }

  const redis = await getIoRedisClient(env);
  if (redis) {
    try {
      await redis.del(redisKey);
    } catch {
      // ignore
    }
  }
}

module.exports = {
  consumeSlidingWindowRateLimit,
  incrementFixedWindowCounter,
  getFixedWindowCount,
  resetFixedWindowCounter,
  runWithDistributedIdempotency,
  resetMemoryRateLimitStore,
};

