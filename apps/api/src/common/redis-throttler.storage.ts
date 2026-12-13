import { ExecutionContext, Injectable, ServiceUnavailableException } from "@nestjs/common";
import { ThrottlerGuard, ThrottlerStorage } from "@nestjs/throttler";
import type { ThrottlerStorageRecord } from "@nestjs/throttler/dist/throttler-storage-record.interface";
import { getTrustedClientIp } from "@matsrc/db/lib/client-ip";
import { incrementFixedWindowCounter } from "@matsrc/db/lib/redis-rate-limit";

/**
 * Distributed `@nestjs/throttler` storage backed by Upstash Redis (`REDIS_URL` or
 * `UPSTASH_REDIS_REST_URL`+`TOKEN`) via `@matsrc/db`, falling back gracefully in
 * local dev/test when Redis isn't configured, and failing closed in prod when
 * `RATE_LIMIT_FAIL_CLOSED=true`.
 */
@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage {
  async increment(key: string, ttl: number): Promise<ThrottlerStorageRecord> {
    const { totalHits, timeToExpireMs, unavailable } = await incrementFixedWindowCounter(
      `throttler:${key}`,
      ttl,
      process.env,
      { failClosedOnOutage: true }
    );
    if (unavailable) {
      throw new ServiceUnavailableException("Service temporarily unavailable");
    }
    return {
      totalHits,
      timeToExpire: Math.max(1, Math.ceil(timeToExpireMs / 1000)),
    };
  }
}

/**
 * Extracts real client IP behind Vercel / reverse proxies (`x-vercel-forwarded-for`
 * first in production) so serverless requests cannot spoof `x-forwarded-for`
 * or share a proxy IP.
 */
@Injectable()
export class ApiThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, any>): Promise<string> {
    return getTrustedClientIp(req?.headers, req?.ip || req?.socket?.remoteAddress || null) ?? "unknown";
  }

  protected generateKey(context: ExecutionContext, suffix: string, name: string): string {
    const handler = context.getHandler()?.name ?? "handler";
    const ctrl = context.getClass()?.name ?? "controller";
    return `${name}:${ctrl}:${handler}:${suffix}`;
  }
}

