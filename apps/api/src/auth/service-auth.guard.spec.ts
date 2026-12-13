import { Controller, ForbiddenException, Get, UnauthorizedException, UseGuards } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildServiceAuthHeaders, signServiceUserAssertion } from "@matsrc/db";
import { resetMemoryRateLimitStore } from "@matsrc/db/lib/redis-rate-limit";
import { AuthModule } from "./auth.module";
import { Public } from "./public.decorator";
import { RoleGuard } from "./role.guard";
import { Roles } from "./roles.decorator";
import { ServiceAuthGuard } from "./service-auth.guard";

function makeExecutionContext(headers: Record<string, string | undefined>, handler?: () => void, controllerClass?: any) {
  const req: any = { headers };
  return {
    req,
    context: {
      getHandler: () => handler ?? (() => {}),
      getClass: () => controllerClass ?? class TestController {},
      switchToHttp: () => ({
        getRequest: () => req,
      }),
    } as any,
  };
}

@Controller("test-admin")
@UseGuards(ServiceAuthGuard, RoleGuard)
@Roles("ADMIN")
class DummyAdminController {
  @Get("ping")
  ping() {
    return { ok: true };
  }
}

@Controller("test-missing-roles")
class DummyNoRolesController {
  @Get("open")
  open() {
    return { ok: true };
  }
}

@Controller("test-public")
@Public()
class DummyPublicController {
  @Get("health")
  health() {
    return { ok: true };
  }
}

@Controller("test-builder")
@Roles("BUILDER")
class DummyBuilderController {
  @Get("orders")
  orders() {
    return { ok: true };
  }
}

describe("ServiceAuthGuard, RoleGuard, and AuthModule", () => {
  beforeEach(() => {
    resetMemoryRateLimitStore();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("rejects raw X-User-* headers and forged Authorization Bearer tokens", async () => {
    vi.stubEnv("INTERNAL_SERVICE_KEY", "test-service-key-123");
    vi.stubEnv("IDENTITY_ASSERTION_SECRET", "test-assertion-secret-456");

    const guard = new ServiceAuthGuard();

    const forgedHeadersCtx = makeExecutionContext({
      "x-user-id": "admin-1",
      "x-user-email": "admin@buildohub.in",
      "x-user-role": "SUPER_ADMIN",
    });
    await expect(guard.canActivate(forgedHeadersCtx.context)).rejects.toThrow(UnauthorizedException);

    const forgedBearerCtx = makeExecutionContext({
      authorization: "Bearer admin-1",
      "x-user-email": "admin@buildohub.in",
      "x-user-role": "SUPER_ADMIN",
    });
    await expect(guard.canActivate(forgedBearerCtx.context)).rejects.toThrow(UnauthorizedException);
  });

  it("takes userId, email, and role strictly from verified X-User-Assertion and ignores X-User-* headers", async () => {
    vi.stubEnv("INTERNAL_SERVICE_KEY", "test-service-key-123");
    vi.stubEnv("IDENTITY_ASSERTION_SECRET", "test-assertion-secret-456");

    const signedHeaders = buildServiceAuthHeaders("web", {
      id: "builder-42",
      email: "builder@example.com",
      name: "Builder One",
      role: "BUILDER",
    });

    const guard = new ServiceAuthGuard();
    const { req, context } = makeExecutionContext({
      ...signedHeaders,
      // Attacker attempts header override alongside valid signed token
      "x-user-id": "superadmin-999",
      "x-user-email": "super@buildohub.in",
      "x-user-role": "SUPER_ADMIN",
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(req.user).toEqual({
      userId: "builder-42",
      email: "builder@example.com",
      role: "BUILDER",
      name: "Builder One",
      phone: undefined,
      serviceName: "web",
    });
  });

  it("rejects replayed jti assertions across separate requests while avoiding double-consumption in one request", async () => {
    vi.stubEnv("INTERNAL_SERVICE_KEY", "test-service-key-123");
    vi.stubEnv("IDENTITY_ASSERTION_SECRET", "test-assertion-secret-456");

    const guard = new ServiceAuthGuard(new Reflector());
    const headers = buildServiceAuthHeaders("admin", {
      id: "adm-1",
      email: "adm@buildohub.in",
      role: "SUPER_ADMIN",
    });

    // First request succeeds (even if ServiceAuthGuard runs twice in APP_GUARD + @UseGuards)
    const first = makeExecutionContext(headers, DummyAdminController.prototype.ping, DummyAdminController);
    await expect(guard.canActivate(first.context)).resolves.toBe(true);
    await expect(guard.canActivate(first.context)).resolves.toBe(true);

    // Second HTTP request reusing the same signed headers MUST be rejected as replay
    const replay = makeExecutionContext(headers, DummyAdminController.prototype.ping, DummyAdminController);
    await expect(guard.canActivate(replay.context)).rejects.toThrow(/replay/i);
  });

  it("rejects expired assertion tokens and wrong service keys", async () => {
    vi.stubEnv("INTERNAL_SERVICE_KEY", "test-service-key-123");
    vi.stubEnv("IDENTITY_ASSERTION_SECRET", "test-assertion-secret-456");

    const guard = new ServiceAuthGuard();
    const expired = signServiceUserAssertion(
      "admin",
      { id: "adm-1", email: "adm@buildohub.in", role: "SUPER_ADMIN" },
      { nowSeconds: Math.floor(Date.now() / 1000) - 600, expiresInSeconds: 60 }
    );

    const expiredCtx = makeExecutionContext({
      "x-service-name": "admin",
      "x-service-key": "test-service-key-123",
      "x-user-assertion": expired,
    });
    await expect(guard.canActivate(expiredCtx.context)).rejects.toThrow(UnauthorizedException);

    const validHeaders = buildServiceAuthHeaders("admin", {
      id: "adm-1",
      email: "adm@buildohub.in",
      role: "ADMIN",
    });
    const wrongKeyCtx = makeExecutionContext({
      ...validHeaders,
      "x-service-key": "wrong-service-key",
    });
    await expect(guard.canActivate(wrongKeyCtx.context)).rejects.toThrow(UnauthorizedException);
  });

  it("enforces fail-closed RoleGuard: rejects missing @Roles unless @Public(), and blocks SUPER_ADMIN on BUILDER routes", async () => {
    vi.stubEnv("INTERNAL_SERVICE_KEY", "test-service-key-123");
    vi.stubEnv("IDENTITY_ASSERTION_SECRET", "test-assertion-secret-456");

    const reflector = new Reflector();
    const authGuard = new ServiceAuthGuard(reflector);
    const roleGuard = new RoleGuard(reflector);

    // Missing @Roles must fail closed
    const adminHeaders1 = buildServiceAuthHeaders("admin", {
      id: "adm-1",
      email: "admin@buildohub.in",
      role: "SUPER_ADMIN",
    });
    const noRolesAttempt = makeExecutionContext(
      adminHeaders1,
      DummyNoRolesController.prototype.open,
      DummyNoRolesController
    );
    await expect(authGuard.canActivate(noRolesAttempt.context)).resolves.toBe(true);
    expect(() => roleGuard.canActivate(noRolesAttempt.context)).toThrow(ForbiddenException);

    // @Public skips both ServiceAuthGuard and RoleGuard
    const publicAttempt = makeExecutionContext({}, DummyPublicController.prototype.health, DummyPublicController);
    await expect(authGuard.canActivate(publicAttempt.context)).resolves.toBe(true);
    expect(roleGuard.canActivate(publicAttempt.context)).toBe(true);

    // SUPER_ADMIN is NOT implicitly allowed onto BUILDER routes
    const adminHeaders2 = buildServiceAuthHeaders("admin", {
      id: "adm-1",
      email: "admin@buildohub.in",
      role: "SUPER_ADMIN",
    });
    const crossPortalAttempt = makeExecutionContext(
      adminHeaders2,
      DummyBuilderController.prototype.orders,
      DummyBuilderController
    );
    await expect(authGuard.canActivate(crossPortalAttempt.context)).resolves.toBe(true);
    expect(() => roleGuard.canActivate(crossPortalAttempt.context)).toThrow(ForbiddenException);

    // Buyer cannot access admin route, ADMIN can access @Roles("ADMIN") route
    const webHeaders = buildServiceAuthHeaders("web", {
      id: "buyer-1",
      email: "buyer@example.com",
      role: "BUILDER",
    });
    const buyerAttempt = makeExecutionContext(
      webHeaders,
      DummyAdminController.prototype.ping,
      DummyAdminController
    );
    await expect(authGuard.canActivate(buyerAttempt.context)).resolves.toBe(true);
    expect(() => roleGuard.canActivate(buyerAttempt.context)).toThrow(ForbiddenException);

    const adminHeaders3 = buildServiceAuthHeaders("admin", {
      id: "adm-1",
      email: "admin@buildohub.in",
      role: "ADMIN",
    });
    const adminAttempt = makeExecutionContext(
      adminHeaders3,
      DummyAdminController.prototype.ping,
      DummyAdminController
    );
    await expect(authGuard.canActivate(adminAttempt.context)).resolves.toBe(true);
    expect(roleGuard.canActivate(adminAttempt.context)).toBe(true);
  });

  it("refuses to start AuthModule in production if required secrets are missing", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("JWT_SECRET", "");
    vi.stubEnv("NEXTAUTH_SECRET", "");
    vi.stubEnv("INTERNAL_SERVICE_KEY", "");
    vi.stubEnv("IDENTITY_ASSERTION_SECRET", "");

    const mod = new AuthModule();
    expect(() => mod.onModuleInit()).toThrow(/Refusing to start in production/);

    vi.stubEnv("JWT_SECRET", "prod-jwt-secret-1");
    vi.stubEnv("INTERNAL_SERVICE_KEY", "prod-service-key-1");
    vi.stubEnv("IDENTITY_ASSERTION_SECRET", "prod-assertion-secret-1");
    expect(() => mod.onModuleInit()).not.toThrow();
  });
});
