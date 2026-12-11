import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import { verifyServiceRequestHeaders } from "@matsrc/db";

/**
 * Enforces signed service-to-service authentication on protected API controllers:
 *  - Requires a valid X-Service-Key compared in constant time.
 *  - Verifies the signed HS256 X-User-Assertion (signature, iss, aud, exp, allowed role).
 *  - Ignores untrusted X-User-* headers and unverified Authorization Bearer tokens.
 */
@Injectable()
export class ServiceAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const result = verifyServiceRequestHeaders(request?.headers ?? {});

    if (!result.ok) {
      throw new UnauthorizedException(result.reason);
    }

    request.user = {
      userId: result.user.userId,
      email: result.user.email,
      role: result.user.role,
      name: result.user.name,
      phone: result.user.phone,
      serviceName: result.user.serviceName,
    };

    return true;
  }
}

