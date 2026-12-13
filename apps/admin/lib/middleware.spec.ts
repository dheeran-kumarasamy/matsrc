import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { evaluateAdminRequest } from "./admin-middleware";

describe("apps/admin evaluateAdminRequest middleware guard", () => {
  it("always allows NextAuth routes under /api/auth/*", () => {
    assert.deepEqual(evaluateAdminRequest("/api/auth/session", null), { action: "allow" });
    assert.deepEqual(evaluateAdminRequest("/api/auth/callback/credentials", undefined), { action: "allow" });
  });

  it("allows unauthenticated users to load /sign-in", () => {
    assert.deepEqual(evaluateAdminRequest("/sign-in", null), { action: "allow" });
  });

  it("redirects authenticated ADMIN/SUPER_ADMIN users away from /sign-in", () => {
    assert.deepEqual(
      evaluateAdminRequest("/sign-in", { email: "ops@buildohub.in", role: "ADMIN" }),
      { action: "redirect", pathname: "/" }
    );
    assert.deepEqual(
      evaluateAdminRequest("/sign-in", { email: "super@buildohub.in", role: "SUPER_ADMIN" }),
      { action: "redirect", pathname: "/" }
    );
  });

  it("returns 401 JSON for unauthenticated requests to /api/admin/* (even with file-like suffixes)", () => {
    assert.deepEqual(evaluateAdminRequest("/api/admin/orders", null), {
      action: "json",
      status: 401,
      message: "Unauthorized",
    });
    assert.deepEqual(evaluateAdminRequest("/api/admin/payments/proof.png", null), {
      action: "json",
      status: 401,
      message: "Unauthorized",
    });
  });

  it("redirects unauthenticated page requests to /sign-in with callbackUrl", () => {
    assert.deepEqual(evaluateAdminRequest("/orders", null), {
      action: "redirect",
      pathname: "/sign-in",
      callbackUrl: "/orders",
    });
  });

  it("rejects BUILDER and SUPPLIER sessions with 403 on /api/admin/* and redirects UI routes to /forbidden", () => {
    for (const role of ["BUILDER", "SUPPLIER", "", "GUEST"]) {
      assert.deepEqual(
        evaluateAdminRequest("/api/admin/vendors", { email: "user@example.com", role }),
        { action: "json", status: 403, message: "Forbidden" }
      );
      assert.deepEqual(
        evaluateAdminRequest("/dashboard", { email: "user@example.com", role }),
        { action: "redirect", pathname: "/forbidden" }
      );
    }
  });

  it("allows ADMIN and SUPER_ADMIN sessions on admin UI and /api/admin/* routes", () => {
    assert.deepEqual(
      evaluateAdminRequest("/api/admin/orders", { email: "ops@buildohub.in", role: "ADMIN" }),
      { action: "allow" }
    );
    assert.deepEqual(
      evaluateAdminRequest("/access", { email: "super@buildohub.in", role: "SUPER_ADMIN" }),
      { action: "allow" }
    );
  });
});

