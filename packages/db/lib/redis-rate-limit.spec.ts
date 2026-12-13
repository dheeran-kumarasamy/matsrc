import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  consumeSlidingWindowRateLimit,
  incrementFixedWindowCounter,
  resetMemoryRateLimitStore,
  runWithDistributedIdempotency,
} from "./redis-rate-limit";

describe("redis-rate-limit (Upstash Redis + memory fallback)", () => {
  beforeEach(() => {
    resetMemoryRateLimitStore();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("enforces sliding-window limit in memory fallback when Redis env is unset or placeholder", async () => {
    const env = { NODE_ENV: "test", REDIS_URL: "redis://default:xxx@xxx.upstash.io:6379" } as NodeJS.ProcessEnv;
    const now = 1_700_000_000_000;

    for (let i = 0; i < 3; i++) {
      const res = await consumeSlidingWindowRateLimit({
        key: "test-user",
        limit: 3,
        windowMs: 60_000,
        now,
        env,
      });
      expect(res.allowed).toBe(true);
      expect(res.backend).toBe("memory");
      expect(res.remaining).toBe(2 - i);
    }

    const blocked = await consumeSlidingWindowRateLimit({
      key: "test-user",
      limit: 3,
      windowMs: 60_000,
      now: now + 1000,
      env,
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.retryAfterMs).toBeGreaterThan(0);

    // Advances past window -> allowed again
    const afterWindow = await consumeSlidingWindowRateLimit({
      key: "test-user",
      limit: 3,
      windowMs: 60_000,
      now: now + 60_001,
      env,
    });
    expect(afterWindow.allowed).toBe(true);
  });

  it("uses Upstash REST pipeline when UPSTASH_REDIS_REST_URL and TOKEN are configured", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          { result: 0 },
          { result: 1 },
          { result: 1 },
          { result: 2 },
          { result: ["member1", "1700000000000"] },
        ]),
        { status: 200 }
      )
    );

    const env = {
      NODE_ENV: "production",
      UPSTASH_REDIS_REST_URL: "https://real-instance.upstash.io",
      UPSTASH_REDIS_REST_TOKEN: "real-token",
    } as NodeJS.ProcessEnv;

    const res = await consumeSlidingWindowRateLimit({
      key: "otp:ip:1.2.3.4",
      limit: 5,
      windowMs: 60_000,
      now: 1_700_000_000_000,
      env,
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(res.allowed).toBe(true);
    expect(res.remaining).toBe(3);
    expect(res.backend).toBe("redis");
  });

  it("increments fixed-window counters and deduplicates idempotent operations", async () => {
    const env = { NODE_ENV: "test" } as NodeJS.ProcessEnv;
    const hit1 = await incrementFixedWindowCounter("public:ip", 60_000, env);
    const hit2 = await incrementFixedWindowCounter("public:ip", 60_000, env);
    expect(hit1.totalHits).toBe(1);
    expect(hit2.totalHits).toBe(2);

    let executions = 0;
    const fn = async () => {
      executions += 1;
      return { ok: true };
    };
    const r1 = await runWithDistributedIdempotency("wa:key:1", 60_000, fn, env);
    const r2 = await runWithDistributedIdempotency("wa:key:1", 60_000, fn, env);
    expect(r1).toEqual({ ok: true });
    expect(r2).toEqual({ ok: true });
    expect(executions).toBe(1);
  });
});

