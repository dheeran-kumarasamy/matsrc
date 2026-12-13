import { ExecutionContext, Injectable } from "@nestjs/common";
import { ThrottlerGuard, ThrottlerStorage } from "@nestjs/throttler";
import type { ThrottlerStorageRecord } from "@nestjs/throttler/dist/throttler-storage-record.interface";
import { incrementFixedWindowCounter } from "@matsrc/db/lib/redis-rate-limit";

/**
 * Distributed `@nestjs/throttler` storage backed by Upstash Redis (`REDIS_URL` or
 * `UPSTASH_REDIS_REST_URL`+`TOKEN`) via `@matsrc/db`, falling back gracefully in
 * local dev/test when Redis isn't configured.
 */
@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage {
  async increment(key: string, ttl: number): Promise<ThrottlerStorageRecord> {
    const { totalHits, timeToExpireMs } = await incrementFixedWindowCounter(`throttler:${key}`, ttl);
    return {
      totalHits,
      timeToExpire: Math.max(1, Math.ceil(timeToExpireMs / 1000)),
    };
  }
}

/**
 * Extracts real client IP behind Vercel / reverse proxies (`x-forwarded-for`)
 * so serverless requests are not throttled together under a shared proxy IP.
 */
@Injectable()
export class ApiThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, any>): Promise<string> {
    const forwarded = req?.headers?.["x-forwarded-for"];
    if (typeof forwarded === "string" && forwarded.trim()) {
      return forwarded.split(",")[0].trim();
    }
    if (Array.isArray(forwarded) && forwarded.length > 0) {
      return String(forwarded[0]).split(",")[0].trim();
    }
    return req?.ip || req?.socket?.remoteAddress || "unknown";
  }

  protected generateKey(context: ExecutionContext, suffix: string, name: string): string {
    const handler = context.getHandler()?.name ?? "handler";
    const ctrl = context.getClass()?.name ?? "controller";
    return `${name}:${ctrl}:${handler}:${suffix}`;
  }
}

