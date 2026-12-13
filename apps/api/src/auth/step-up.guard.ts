import { CanActivate, ExecutionContext, ForbiddenException, Injectable, Optional } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { IS_PUBLIC_KEY } from "./public.decorator";
import { STEP_UP_MAX_AGE_SECONDS_KEY } from "./step-up.decorator";

@Injectable()
export class StepUpGuard implements CanActivate {
  constructor(@Optional() private readonly reflector?: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const handler = context.getHandler();
    const controllerClass = typeof context.getClass === "function" ? context.getClass() : undefined;

    if (this.reflector && typeof this.reflector.getAllAndOverride === "function" && controllerClass) {
      const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [handler, controllerClass]);
      if (isPublic) return true;
    }

    const maxAgeSeconds =
      (this.reflector && typeof this.reflector.getAllAndOverride === "function" && controllerClass
        ? this.reflector.getAllAndOverride<number>(STEP_UP_MAX_AGE_SECONDS_KEY, [handler, controllerClass])
        : undefined) ??
      (this.reflector ? this.reflector.get<number>(STEP_UP_MAX_AGE_SECONDS_KEY, handler) : undefined);

    if (typeof maxAgeSeconds !== "number" || maxAgeSeconds <= 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const user = request?.user as
      | { serviceName?: string; role?: string; stepUpVerifiedAt?: number | null }
      | undefined;

    // Non-admin services (e.g., web/supplier) can NEVER carry admin step-up privileges.
    if (!user || user.serviceName !== "admin" || (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN")) {
      throw new ForbiddenException({
        code: "FORBIDDEN",
        message: "Admin service authentication required",
      });
    }

    if (process.env.ADMIN_STEP_UP_ENFORCED !== "true") {
      return true;
    }

    const stepUpAt = user.stepUpVerifiedAt;
    const now = Date.now();
    if (
      typeof stepUpAt !== "number" ||
      !Number.isFinite(stepUpAt) ||
      stepUpAt > now + 60_000 ||
      now - stepUpAt > maxAgeSeconds * 1000
    ) {
      throw new ForbiddenException({
        code: "STEP_UP_REQUIRED",
        message: "Recent MFA step-up verification within 5 minutes is required",
      });
    }

    return true;
  }
}

