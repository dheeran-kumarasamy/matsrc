import { Injectable, CanActivate, ExecutionContext, ForbiddenException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { IS_PUBLIC_KEY } from "./public.decorator";
import { ROLES_KEY } from "./roles.decorator";

@Injectable()
export class RoleGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const handler = context.getHandler();
    const controllerClass = typeof context.getClass === "function" ? context.getClass() : undefined;

    const isPublic =
      typeof this.reflector.getAllAndOverride === "function" && controllerClass
        ? this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [handler, controllerClass])
        : false;
    if (isPublic) {
      return true;
    }

    const requiredRoles =
      (typeof this.reflector.getAllAndOverride === "function" && controllerClass
        ? this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [handler, controllerClass])
        : undefined) ??
      this.reflector.get<string[]>(ROLES_KEY, handler) ??
      (controllerClass ? this.reflector.get<string[]>(ROLES_KEY, controllerClass) : undefined);

    // Deny-by-default: non-@Public endpoints MUST declare explicit @Roles(...).
    if (!requiredRoles || requiredRoles.length === 0) {
      throw new ForbiddenException("Endpoint missing explicit role policy");
    }

    const request = context.switchToHttp().getRequest();
    const user = request.user;

    if (!user) {
      throw new ForbiddenException("Insufficient permissions");
    }

    if (
      user.role === "SUPER_ADMIN" &&
      (requiredRoles.includes("ADMIN") || requiredRoles.includes("SUPER_ADMIN"))
    ) {
      return true;
    }

    if (!requiredRoles.includes(user.role)) {
      throw new ForbiddenException("Insufficient permissions");
    }

    return true;
  }
}
