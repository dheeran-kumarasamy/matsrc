import "reflect-metadata";
import { GUARDS_METADATA, METHOD_METADATA, MODULE_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { describe, expect, it } from "vitest";
import { AppModule } from "../app.module";
import { IS_PUBLIC_KEY } from "src/auth/public.decorator";
import { RoleGuard } from "src/auth/role.guard";
import { ROLES_KEY } from "src/auth/roles.decorator";
import { ServiceAuthGuard } from "src/auth/service-auth.guard";

function collectModuleControllers(rootModule: any): any[] {
  const visited = new Set<any>();
  const controllers: any[] = [];

  function visit(entry: any) {
    if (!entry) return;
    const mod = typeof entry === "object" && "module" in entry ? entry.module : entry;
    if (!mod || visited.has(mod)) return;
    visited.add(mod);

    const directControllers = [
      ...(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, mod) ?? []),
      ...((typeof entry === "object" && Array.isArray(entry.controllers) ? entry.controllers : []) as any[]),
    ];
    controllers.push(...directControllers);

    const imports = [
      ...(Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod) ?? []),
      ...((typeof entry === "object" && Array.isArray(entry.imports) ? entry.imports : []) as any[]),
    ];
    for (const imp of imports) {
      visit(imp);
    }
  }

  visit(rootModule);
  return Array.from(new Set(controllers));
}

function getRouteHandlers(ctrl: any): Array<{ name: string; fn: (...args: any[]) => any }> {
  const proto = ctrl.prototype;
  const names = Object.getOwnPropertyNames(proto).filter((n) => n !== "constructor");
  const handlers: Array<{ name: string; fn: (...args: any[]) => any }> = [];
  for (const name of names) {
    const fn = proto[name];
    if (typeof fn === "function" && Reflect.hasMetadata(METHOD_METADATA, fn)) {
      handlers.push({ name, fn });
    }
  }
  return handlers;
}

describe("NestJS controller & admin route authorization reflection invariant", () => {
  it("requires explicit @Roles(...) on every non-@Public() route and ServiceAuthGuard+RoleGuard on all admin controllers", () => {
    const controllers = collectModuleControllers(AppModule);
    expect(controllers.length).toBeGreaterThanOrEqual(30);

    const violations: string[] = [];

    for (const ctrl of controllers) {
      const ctrlPath = String(Reflect.getMetadata(PATH_METADATA, ctrl) ?? "");
      const classPublic = Boolean(Reflect.getMetadata(IS_PUBLIC_KEY, ctrl));
      const classGuards: any[] = Reflect.getMetadata(GUARDS_METADATA, ctrl) ?? [];
      const classRoles: string[] = Reflect.getMetadata(ROLES_KEY, ctrl) ?? [];
      const isAdminController = ctrlPath === "admin" || ctrlPath.startsWith("admin/");

      const handlers = getRouteHandlers(ctrl);
      expect(handlers.length, `Expected at least 1 route handler on ${ctrl.name}`).toBeGreaterThan(0);

      if (isAdminController) {
        if (classPublic) {
          violations.push(`${ctrl.name} (${ctrlPath}) must NEVER be @Public()`);
        }
        const hasServiceGuard = classGuards.some(
          (g) => g === ServiceAuthGuard || g?.name === "ServiceAuthGuard"
        );
        const hasRoleGuard = classGuards.some(
          (g) => g === RoleGuard || g?.name === "RoleGuard"
        );
        if (!hasServiceGuard || !hasRoleGuard) {
          violations.push(`${ctrl.name} (${ctrlPath}) must apply @UseGuards(ServiceAuthGuard, RoleGuard)`);
        }
      }

      for (const { name, fn } of handlers) {
        const handlerPublic = Boolean(Reflect.getMetadata(IS_PUBLIC_KEY, fn));
        const handlerRoles: string[] = Reflect.getMetadata(ROLES_KEY, fn) ?? [];
        const effectivePublic = classPublic || handlerPublic;
        const effectiveRoles = handlerRoles.length > 0 ? handlerRoles : classRoles;

        if (isAdminController && handlerPublic) {
          violations.push(`${ctrl.name}.${name} (${ctrlPath}) must NEVER be @Public()`);
        }

        if (!effectivePublic && effectiveRoles.length === 0) {
          violations.push(`${ctrl.name}.${name} (${ctrlPath}) lacks @Roles(...) and is not @Public()`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});

