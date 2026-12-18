import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isAllowedAdminProxyRoute } from "./admin-proxy";
import { MENU_CONFIG } from "./rbac-shared";

describe("PR 6 Admin UI Proxy Allowlist & Menu Config", () => {
  it("allows four-eyes approvals and PII reveal endpoints strictly", () => {
    assert.equal(isAllowedAdminProxyRoute("admin/approvals", "GET"), true);
    assert.equal(isAllowedAdminProxyRoute("admin/approvals/apr_123/approve", "POST"), true);
    assert.equal(isAllowedAdminProxyRoute("admin/approvals/apr_123/reject", "POST"), true);
    assert.equal(isAllowedAdminProxyRoute("admin/pii/reveal", "POST"), true);
    assert.equal(isAllowedAdminProxyRoute("admin/pricing/sources/src_123/test-connection", "POST"), true);
    assert.equal(isAllowedAdminProxyRoute("admin/pricing/sources/src_123/config", "PATCH"), true);

    assert.equal(isAllowedAdminProxyRoute("admin/approvals/apr_123/approve", "GET"), false);
    assert.equal(isAllowedAdminProxyRoute("admin/pii/reveal", "GET"), false);
    assert.equal(isAllowedAdminProxyRoute("admin/pricing/sources/src_123/test-connection", "GET"), false);
    assert.equal(isAllowedAdminProxyRoute("admin/approvals/../users/approve", "POST"), false);
    assert.equal(isAllowedAdminProxyRoute("builder/orders", "GET"), false);
  });

  it("includes approvals in MENU_CONFIG", () => {
    assert.ok(MENU_CONFIG.some((m) => m.key === "approvals" && m.href === "/approvals"));
  });
});

