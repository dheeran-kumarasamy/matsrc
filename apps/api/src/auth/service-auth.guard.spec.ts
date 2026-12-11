import { Controller, ForbiddenException, Get, UnauthorizedException, UseGuards } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildServiceAuthHeaders, signServiceUserAssertion } from "@matsrc/db";
import { AuthModule } from "./auth.module";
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

describe("ServiceAuthGuard, RoleGuard, and AuthModule", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("rejects raw X-User-* headers and forged Authorization Bearer tokens", () => {
    vi.stubEnv("INTERNAL_SERVICE_KEY", "test-service-key-123");
    vi.stubEnv("IDENTITY_ASSERTION_SECRET", "test-assertion-secret-456");

    const guard = new ServiceAuthGuard();

    const forgedHeadersCtx = makeExecutionContext({
      "x-user-id": "admin-1",
      "x-user-email": "admin@buildohub.in",
      "x-user-role": "SUPER_ADMIN",
    });
    expect(() => guard.canActivate(forgedHeadersCtx.context)).toThrow(UnauthorizedException);

    const forgedBearerCtx = makeExecutionContext({
      authorization: "Bearer admin-1",
      "x-user-email": "admin@buildohub.in",
      "x-user-role": "SUPER_ADMIN",
    });
    expect(() => guard.canActivate(forgedBearerCtx.context)).toThrow(UnauthorizedException);
  });

  it("takes userId, email, and role strictly from verified X-User-Assertion and ignores X-User-* headers", () => {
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

    expect(guard.canActivate(context)).toBe(true);
    expect(req.user).toEqual({
      userId: "builder-42",
      email: "builder@example.com",
      role: "BUILDER",
      name: "Builder One",
      phone: undefined,
      serviceName: "web",
    });
  });

  it("rejects expired assertion tokens and wrong service keys", () => {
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
    expect(() => guard.canActivate(expiredCtx.context)).toThrow(UnauthorizedException);

    const validHeaders = buildServiceAuthHeaders("admin", {
      id: "adm-1",
      email: "adm@buildohub.in",
      role: "ADMIN",
    });
    const wrongKeyCtx = makeExecutionContext({
      ...validHeaders,
      "x-service-key": "wrong-service-key",
    });
    expect(() => guard.canActivate(wrongKeyCtx.context)).toThrow(UnauthorizedException);
  });

  it("enforces class-level @Roles via RoleGuard after ServiceAuthGuard", () => {
    vi.stubEnv("INTERNAL_SERVICE_KEY", "test-service-key-123");
    vi.stubEnv("IDENTITY_ASSERTION_SECRET", "test-assertion-secret-456");

    const authGuard = new ServiceAuthGuard();
    const roleGuard = new RoleGuard(new Reflector());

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
    expect(authGuard.canActivate(buyerAttempt.context)).toBe(true);
    expect(() => roleGuard.canActivate(buyerAttempt.context)).toThrow(ForbiddenException);

    const adminHeaders = buildServiceAuthHeaders("admin", {
      id: "adm-1",
      email: "admin@buildohub.in",
      role: "ADMIN",
    });
    const adminAttempt = makeExecutionContext(
      adminHeaders,
      DummyAdminController.prototype.ping,
      DummyAdminController
    );
    expect(authGuard.canActivate(adminAttempt.context)).toBe(true);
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

