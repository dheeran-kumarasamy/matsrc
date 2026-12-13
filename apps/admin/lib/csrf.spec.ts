import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { adminAuthEdgeConfig } from "../auth.config";
import { verifyCloudflareAccessEdgeHook } from "./cloudflare-access";
import {
  isAllowedAdminOrigin,
  isCsrfExemptPath,
  isMutatingHttpMethod,
  verifyCsrfDoubleSubmit,
} from "./csrf";

describe("admin CSRF, __Host- cookies, and Cloudflare Access hook", () => {
  it("enforces __Host- HttpOnly Strict cookies without Domain in HTTPS/prod config", () => {
    const sessionCookie = adminAuthEdgeConfig.cookies?.sessionToken;
    assert.ok(sessionCookie);
    assert.equal(sessionCookie.options?.httpOnly, true);
    assert.equal(sessionCookie.options?.sameSite, "strict");
    assert.equal(sessionCookie.options?.path, "/");
    assert.equal((sessionCookie.options as any)?.domain, undefined);
  });

  it("validates Origin strictly for admin mutations", () => {
    const prodEnv = { NODE_ENV: "production", VERCEL_ENV: "production" } as NodeJS.ProcessEnv;

    assert.equal(isAllowedAdminOrigin(new Headers({ origin: "https://admin.buildohub.in" }), prodEnv), true);
    assert.equal(isAllowedAdminOrigin(new Headers(), prodEnv), false);
    assert.equal(isAllowedAdminOrigin(new Headers({ origin: "http://admin.buildohub.in" }), prodEnv), false);
    assert.equal(isAllowedAdminOrigin(new Headers({ origin: "https://matsrc-admin.vercel.app" }), prodEnv), false);
    assert.equal(isAllowedAdminOrigin(new Headers({ origin: "https://evil.example" }), prodEnv), false);
  });

  it("validates double-submit x-csrf-token against CSRF cookie in constant time", () => {
    const validToken = "0123456789abcdef0123456789abcdef";
    assert.equal(
      verifyCsrfDoubleSubmit({
        headers: new Headers({ "x-csrf-token": validToken }),
        cookieValue: validToken,
      }),
      true
    );
    assert.equal(
      verifyCsrfDoubleSubmit({
        headers: new Headers({ "x-csrf-token": "wrong" }),
        cookieValue: validToken,
      }),
      false
    );
    assert.equal(
      verifyCsrfDoubleSubmit({
        headers: new Headers(),
        cookieValue: validToken,
      }),
      false
    );
    assert.equal(isMutatingHttpMethod("POST"), true);
    assert.equal(isMutatingHttpMethod("GET"), false);
    assert.equal(isCsrfExemptPath("/api/auth/callback/credentials"), true);
    assert.equal(isCsrfExemptPath("/api/admin/orders/1/cancel"), false);
  });

  it("skips Cloudflare Access check when disabled and fails closed when ADMIN_EDGE_GATEWAY_REQUIRED=true", async () => {
    const disabled = await verifyCloudflareAccessEdgeHook(new Headers(), {
      NODE_ENV: "production",
      ADMIN_EDGE_GATEWAY_REQUIRED: "false",
    } as NodeJS.ProcessEnv);
    assert.equal(disabled.ok, true);

    const enabledMissing = await verifyCloudflareAccessEdgeHook(new Headers(), {
      NODE_ENV: "production",
      ADMIN_EDGE_GATEWAY_REQUIRED: "true",
      CLOUDFLARE_ACCESS_TEAM_DOMAIN: "https://team.cloudflareaccess.com",
      CLOUDFLARE_ACCESS_AUD: "aud-123",
    } as NodeJS.ProcessEnv);
    assert.equal(enabledMissing.ok, false);
  });
});

