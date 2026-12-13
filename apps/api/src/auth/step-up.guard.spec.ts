import { ForbiddenException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StepUpGuard } from "./step-up.guard";
import { STEP_UP_MAX_AGE_SECONDS_KEY } from "./step-up.decorator";

function makeContext(user: any, maxAgeSeconds?: number) {
  const handler = () => {};
  const controllerClass = class TestAdminCtrl {};
  const reflector = {
    getAllAndOverride: vi.fn((key: string) => {
      if (key === STEP_UP_MAX_AGE_SECONDS_KEY) return maxAgeSeconds;
      return false;
    }),
    get: vi.fn(),
  } as unknown as Reflector;

  const context = {
    getHandler: () => handler,
    getClass: () => controllerClass,
    switchToHttp: () => ({
      getRequest: () => ({ user }),
    }),
  } as any;

  return { guard: new StepUpGuard(reflector), context };
}

describe("StepUpGuard", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("rejects missing or expired stepUpVerifiedAt when ADMIN_STEP_UP_ENFORCED=true", () => {
    vi.stubEnv("ADMIN_STEP_UP_ENFORCED", "true");

    const missing = makeContext(
      { serviceName: "admin", role: "ADMIN", stepUpVerifiedAt: null },
      300
    );
    expect(() => missing.guard.canActivate(missing.context)).toThrow(ForbiddenException);

    const expired = makeContext(
      { serviceName: "admin", role: "SUPER_ADMIN", stepUpVerifiedAt: Date.now() - 301_000 },
      300
    );
    expect(() => expired.guard.canActivate(expired.context)).toThrow(ForbiddenException);
  });

  it("rejects non-admin services even if stepUpVerifiedAt were somehow attached", () => {
    vi.stubEnv("ADMIN_STEP_UP_ENFORCED", "true");
    const nonAdmin = makeContext(
      { serviceName: "web", role: "BUILDER", stepUpVerifiedAt: Date.now() },
      300
    );
    expect(() => nonAdmin.guard.canActivate(nonAdmin.context)).toThrow(ForbiddenException);
  });

  it("allows fresh admin step-up assertions within 300s", () => {
    vi.stubEnv("ADMIN_STEP_UP_ENFORCED", "true");
    const valid = makeContext(
      { serviceName: "admin", role: "ADMIN", stepUpVerifiedAt: Date.now() - 60_000 },
      300
    );
    expect(valid.guard.canActivate(valid.context)).toBe(true);
  });

  it("skips freshness requirement when ADMIN_STEP_UP_ENFORCED is not enabled", () => {
    vi.stubEnv("ADMIN_STEP_UP_ENFORCED", "false");
    const rolloutGrace = makeContext(
      { serviceName: "admin", role: "ADMIN", stepUpVerifiedAt: null },
      300
    );
    expect(rolloutGrace.guard.canActivate(rolloutGrace.context)).toBe(true);
  });
});

