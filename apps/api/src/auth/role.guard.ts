import { Injectable, CanActivate, ExecutionContext, ForbiddenException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";

@Injectable()
export class RoleGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const handler = context.getHandler();
    const controllerClass = typeof context.getClass === "function" ? context.getClass() : undefined;

    const requiredRoles =
      (typeof this.reflector.getAllAndOverride === "function" && controllerClass
        ? this.reflector.getAllAndOverride<string[]>("roles", [handler, controllerClass])
        : undefined) ??
      this.reflector.get<string[]>("roles", handler) ??
      (controllerClass ? this.reflector.get<string[]>("roles", controllerClass) : undefined);

    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const user = request.user;

    if (!user) {
      throw new ForbiddenException("Insufficient permissions");
    }

    if (user.role === "SUPER_ADMIN") {
      return true;
    }

    if (!requiredRoles.includes(user.role)) {
      throw new ForbiddenException("Insufficient permissions");
    }

    return true;
  }
}
