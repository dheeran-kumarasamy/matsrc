import { ExecutionContext } from "@nestjs/common";
import { beforeEach, describe, expect, it } from "vitest";
import { resetMemoryRateLimitStore } from "@matsrc/db/lib/redis-rate-limit";
import { ApiThrottlerGuard, RedisThrottlerStorage } from "./redis-throttler.storage";

describe("RedisThrottlerStorage & ApiThrottlerGuard", () => {
  beforeEach(() => {
    resetMemoryRateLimitStore();
  });

  it("increments throttler hit counts and returns seconds-based timeToExpire", async () => {
    const storage = new RedisThrottlerStorage();
    const first = await storage.increment("public:ip-1", 60_000);
    const second = await storage.increment("public:ip-1", 60_000);

    expect(first.totalHits).toBe(1);
    expect(second.totalHits).toBe(2);
    expect(second.timeToExpire).toBeGreaterThanOrEqual(1);
    expect(second.timeToExpire).toBeLessThanOrEqual(60);
  });

  it("extracts client IP from x-forwarded-for in ApiThrottlerGuard", async () => {
    const guard = new ApiThrottlerGuard({} as any, {} as any, {} as any);
    const tracker = await (guard as any).getTracker({
      headers: { "x-forwarded-for": "203.0.113.9, 10.0.0.1" },
      ip: "127.0.0.1",
    });
    expect(tracker).toBe("203.0.113.9");

    const ctx = {
      getHandler: () => ({ name: "getCatalog" }),
      getClass: () => ({ name: "PublicCatalogController" }),
    } as unknown as ExecutionContext;
    const key = (guard as any).generateKey(ctx, "203.0.113.9", "default");
    expect(key).toBe("default:PublicCatalogController:getCatalog:203.0.113.9");
  });

  it("prefers x-vercel-forwarded-for over x-forwarded-for in ApiThrottlerGuard", async () => {
    const guard = new ApiThrottlerGuard({} as any, {} as any, {} as any);
    const tracker = await (guard as any).getTracker({
      headers: {
        "x-forwarded-for": "1.2.3.4",
        "x-vercel-forwarded-for": "198.51.100.44",
      },
      ip: "127.0.0.1",
    });
    expect(tracker).toBe("198.51.100.44");
  });
});

