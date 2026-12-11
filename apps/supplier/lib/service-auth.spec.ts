import { afterEach, describe, expect, it, vi } from "vitest";
import { verifyServiceRequestHeaders } from "@matsrc/db";
import { getSupplierServiceHeaders } from "./service-auth";

describe("supplier service auth", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("signs supplier headers with SUPPLIER role and verifiable X-Service-Key + X-User-Assertion", () => {
    vi.stubEnv("INTERNAL_SERVICE_KEY", "sup-test-service-key");
    vi.stubEnv("IDENTITY_ASSERTION_SECRET", "sup-test-assertion-secret");

    const headers = getSupplierServiceHeaders({
      id: "sup-user-9",
      email: "vendor@example.com",
      name: "Acme Metals",
      role: "SUPER_ADMIN",
    });

    expect(headers["X-User-Id"]).toBeUndefined();
    expect(headers["X-User-Role"]).toBeUndefined();

    const verified = verifyServiceRequestHeaders(headers);
    expect(verified).toEqual({
      ok: true,
      user: {
        userId: "sup-user-9",
        email: "vendor@example.com",
        role: "SUPPLIER",
        name: "Acme Metals",
        phone: undefined,
        serviceName: "supplier",
        issuer: "matsrc-supplier",
      },
    });
  });

  it("throws when supplier service or assertion secrets are missing", () => {
    vi.stubEnv("SUPPLIER_SERVICE_SECRET", "");
    vi.stubEnv("INTERNAL_SERVICE_KEY", "");
    vi.stubEnv("API_SERVICE_KEY", "");
    vi.stubEnv("SUPPLIER_ASSERTION_SECRET", "");
    vi.stubEnv("IDENTITY_ASSERTION_SECRET", "");

    expect(() =>
      getSupplierServiceHeaders({ id: "s1", email: "s@example.com", role: "SUPPLIER" })
    ).toThrow(/Missing service key secret/);
  });
});

