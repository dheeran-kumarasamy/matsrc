import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { verifyServiceRequestHeadersWithJti } from "@matsrc/db";
import { incrementFixedWindowCounter } from "@matsrc/db/lib/redis-rate-limit";
import { IS_PUBLIC_KEY } from "./public.decorator";

const SERVICE_ASSERTION_REPLAY_TTL_MS = 90_000;

/**
 * Enforces signed service-to-service authentication on protected API controllers:
 *  - Skips only routes explicitly decorated with `@Public()`.
 *  - Requires a valid X-Service-Key compared in constant time.
 *  - Verifies the signed HS256 X-User-Assertion (signature, iss, aud, exp, jti, allowed role).
 *  - Rejects replayed `jti` nonces via Redis (fail-closed when RATE_LIMIT_FAIL_CLOSED=true).
 *  - Ignores untrusted X-User-* headers and unverified Authorization Bearer tokens.
 */
@Injectable()
export class ServiceAuthGuard implements CanActivate {
  constructor(@Optional() private readonly reflector?: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector && typeof this.reflector.getAllAndOverride === "function") {
      const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
        context.getHandler(),
        context.getClass(),
      ]);
      if (isPublic) {
        return true;
      }
    }

    const request = context.switchToHttp().getRequest();
    if (request?.__serviceAuthVerified === true && request.user) {
      return true;
    }

    const result = verifyServiceRequestHeadersWithJti(request?.headers ?? {});
    if (!result.ok) {
      throw new UnauthorizedException(result.reason);
    }

    const replayCheck = await incrementFixedWindowCounter(
      `svc:jti:${result.user.serviceName}:${result.jti}`,
      SERVICE_ASSERTION_REPLAY_TTL_MS,
      process.env,
      { failClosedOnOutage: true }
    );

    if (replayCheck.unavailable) {
      throw new ServiceUnavailableException("Service authentication store unavailable");
    }

    if (replayCheck.totalHits > 1) {
      throw new UnauthorizedException("Identity assertion token replay detected");
    }

    if (request) {
      request.user = {
        userId: result.user.userId,
        email: result.user.email,
        role: result.user.role,
        name: result.user.name,
        phone: result.user.phone,
        serviceName: result.user.serviceName,
        ...(result.user.serviceName === "admin"
          ? {
              adminRoles: result.user.adminRoles ?? null,
              mfaVerifiedAt: result.user.mfaVerifiedAt ?? null,
              stepUpVerifiedAt: result.user.stepUpVerifiedAt ?? null,
            }
          : {}),
      };
      request.__serviceAuthVerified = true;
    }

    return true;
  }
}
