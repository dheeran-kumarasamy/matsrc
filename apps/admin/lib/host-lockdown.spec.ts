import test from "node:test";
import assert from "node:assert/strict";
import { buildAdminCspHeaders, getValidatedAdminOrigin, isAllowedAdminHost } from "./host-lockdown";

test("apps/admin host lockdown", async (t) => {
  await t.test("allows admin.buildohub.in in production", () => {
    const ok = isAllowedAdminHost(
      new Headers({ host: "admin.buildohub.in" }),
      { NODE_ENV: "production", VERCEL_ENV: "production" } as NodeJS.ProcessEnv
    );
    assert.equal(ok, true);
  });

  await t.test("blocks *.vercel.app host and preview aliases in production", () => {
    for (const badHost of [
      "matsrc-admin.vercel.app",
      "matsrc-admin-git-main-dheerans-projects.vercel.app",
      "evil.example.com",
    ]) {
      const ok = isAllowedAdminHost(
        new Headers({ host: badHost }),
        { NODE_ENV: "production", VERCEL_ENV: "production" } as NodeJS.ProcessEnv
      );
      assert.equal(ok, false, `Expected ${badHost} to be blocked`);
    }
  });

  await t.test("blocks spoofed x-forwarded-host even when Host matches", () => {
    const ok = isAllowedAdminHost(
      new Headers({
        host: "admin.buildohub.in",
        "x-forwarded-host": "matsrc-admin.vercel.app",
      }),
      { NODE_ENV: "production", VERCEL_ENV: "production" } as NodeJS.ProcessEnv
    );
    assert.equal(ok, false);
  });

  await t.test("blocks requests missing both host headers", () => {
    const ok = isAllowedAdminHost(new Headers(), { NODE_ENV: "production" } as NodeJS.ProcessEnv);
    assert.equal(ok, false);
  });

  await t.test("allows localhost only in local non-Vercel dev/test", () => {
    assert.equal(
      isAllowedAdminHost(
        new Headers({ host: "localhost:3002" }),
        { NODE_ENV: "development" } as NodeJS.ProcessEnv
      ),
      true
    );
    assert.equal(
      isAllowedAdminHost(
        new Headers({ host: "localhost:3002" }),
        { NODE_ENV: "production", VERCEL_ENV: "production" } as NodeJS.ProcessEnv
      ),
      false
    );
  });

  await t.test("emits report-only nonce CSP by default and enforces strict nonce CSP when configured", () => {
    const ro = buildAdminCspHeaders({ nonce: "abc123", isDev: false, isPreview: false, mode: "report-only" });
    assert.ok(ro.cspReportOnly);
    assert.match(ro.cspReportOnly!, /'nonce-abc123'/);
    assert.match(ro.cspReportOnly!, /frame-ancestors 'none'/);
    assert.equal(ro.cspReportOnly!.includes("'unsafe-inline'"), false);

    const enforced = buildAdminCspHeaders({ nonce: "xyz789", isDev: false, isPreview: false, mode: "enforce" });
    assert.equal(enforced.cspReportOnly, null);
    assert.match(enforced.csp, /'nonce-xyz789'/);
    assert.equal(enforced.csp.includes("'unsafe-inline'"), false);
  });

  await t.test("preserves validated custom admin host origin instead of NextAuth fallback URL", () => {
    const origin = getValidatedAdminOrigin(
      new Headers({ host: "admin.buildohub.in", "x-forwarded-proto": "https" }),
      "https://matsrc-admin.vercel.app/orders",
      { NODE_ENV: "production", VERCEL_ENV: "production" } as NodeJS.ProcessEnv
    );
    assert.equal(origin, "https://admin.buildohub.in");
  });
});

