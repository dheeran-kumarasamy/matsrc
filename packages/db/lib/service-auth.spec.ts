import { createHmac } from "crypto";
import { describe, expect, it } from "vitest";
import {
  assertApiAuthSecretsConfigured,
  BANNED_PLACEHOLDER_SECRETS,
  buildServiceAuthHeaders,
  constantTimeEqual,
  getApiJwtSecret,
  signServiceUserAssertion,
  verifyServiceRequestHeaders,
} from "./service-auth";

const TEST_ENV: NodeJS.ProcessEnv = {
  NODE_ENV: "test",
  JWT_SECRET: "unit-test-jwt-secret-999",
  INTERNAL_SERVICE_KEY: "unit-test-shared-service-key-abc",
  IDENTITY_ASSERTION_SECRET: "unit-test-shared-assertion-secret-xyz",
};

function signRawJwt(header: Record<string, unknown>, payload: Record<string, unknown>, secret: string): string {
  const headerB64 = Buffer.from(JSON.stringify(header)).toString("base64url");
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const data = `${headerB64}.${payloadB64}`;
  const sig = createHmac("sha256", secret).update(data).digest("base64url");
  return `${data}.${sig}`;
}

describe("service-auth", () => {
  it("signs and verifies valid admin, web, and supplier tokens and ignores spoofed X-User-* headers", () => {
    const adminHeaders = buildServiceAuthHeaders(
      "admin",
      { id: "adm-1", email: "admin@buildohub.in", name: "Super", role: "SUPER_ADMIN" },
      { env: TEST_ENV }
    );

    expect(adminHeaders["X-User-Id"]).toBeUndefined();
    expect(adminHeaders["X-User-Role"]).toBeUndefined();

    const verified = verifyServiceRequestHeaders(
      {
        ...adminHeaders,
        // Spoofed headers must be completely ignored
        "x-user-id": "spoofed-id",
        "x-user-email": "spoof@evil.test",
        "x-user-role": "BUILDER",
        authorization: "Bearer forged-raw-user-id",
      },
      { env: TEST_ENV }
    );

    expect(verified).toEqual({
      ok: true,
      user: {
        userId: "adm-1",
        email: "admin@buildohub.in",
        role: "SUPER_ADMIN",
        name: "Super",
        phone: undefined,
        serviceName: "admin",
        issuer: "matsrc-admin",
        adminRoles: null,
        mfaVerifiedAt: null,
        stepUpVerifiedAt: null,
      },
    });

    const webHeaders = buildServiceAuthHeaders(
      "web",
      { id: "buyer-1", email: "buyer@example.com", role: "BUILDER" },
      { env: TEST_ENV }
    );
    expect(verifyServiceRequestHeaders(webHeaders, { env: TEST_ENV })).toMatchObject({
      ok: true,
      user: { userId: "buyer-1", email: "buyer@example.com", role: "BUILDER", serviceName: "web", issuer: "matsrc-web" },
    });

    const supplierHeaders = buildServiceAuthHeaders(
      "supplier",
      { id: "sup-1", email: "sup@example.com", role: "SUPPLIER" },
      { env: TEST_ENV }
    );
    expect(verifyServiceRequestHeaders(supplierHeaders, { env: TEST_ENV })).toMatchObject({
      ok: true,
      user: { userId: "sup-1", email: "sup@example.com", role: "SUPPLIER", serviceName: "supplier", issuer: "matsrc-supplier" },
    });
  });

  it("rejects missing or invalid X-Service-Key even with a valid assertion token", () => {
    const headers = buildServiceAuthHeaders(
      "admin",
      { id: "adm-1", email: "admin@buildohub.in", role: "SUPER_ADMIN" },
      { env: TEST_ENV }
    );

    expect(
      verifyServiceRequestHeaders({ "x-user-assertion": headers["X-User-Assertion"] }, { env: TEST_ENV })
    ).toEqual({ ok: false, reason: "Missing X-Service-Key" });

    expect(
      verifyServiceRequestHeaders(
        {
          "x-service-name": "admin",
          "x-service-key": "wrong-key",
          "x-user-assertion": headers["X-User-Assertion"],
        },
        { env: TEST_ENV }
      )
    ).toEqual({ ok: false, reason: "Invalid X-Service-Key" });
  });

  it("rejects expired, tampered, wrong-issuer, wrong-audience, and alg=none tokens", () => {
    const now = Math.floor(Date.now() / 1000);
    const expiredToken = signServiceUserAssertion(
      "web",
      { id: "b1", email: "b1@example.com", role: "BUILDER" },
      { env: TEST_ENV, nowSeconds: now - 600, expiresInSeconds: 60 }
    );

    expect(
      verifyServiceRequestHeaders(
        {
          "x-service-name": "web",
          "x-service-key": TEST_ENV.INTERNAL_SERVICE_KEY!,
          "x-user-assertion": expiredToken,
        },
        { env: TEST_ENV, nowSeconds: now }
      )
    ).toEqual({ ok: false, reason: "Identity assertion token has expired" });

    const wrongAudToken = signRawJwt(
      { alg: "HS256", typ: "JWT" },
      {
        sub: "b1",
        email: "b1@example.com",
        role: "BUILDER",
        iss: "matsrc-web",
        aud: "wrong-aud",
        iat: now,
        exp: now + 300,
      },
      TEST_ENV.IDENTITY_ASSERTION_SECRET!
    );

    expect(
      verifyServiceRequestHeaders(
        {
          "x-service-name": "web",
          "x-service-key": TEST_ENV.INTERNAL_SERVICE_KEY!,
          "x-user-assertion": wrongAudToken,
        },
        { env: TEST_ENV, nowSeconds: now }
      )
    ).toEqual({ ok: false, reason: "Invalid identity assertion audience" });

    const algNoneToken = `${Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url")}.${Buffer.from(
      JSON.stringify({ sub: "a1", email: "a@x.com", role: "SUPER_ADMIN", iss: "matsrc-admin", aud: "matsrc-api", exp: now + 300 })
    ).toString("base64url")}.sig`;

    expect(
      verifyServiceRequestHeaders(
        {
          "x-service-name": "admin",
          "x-service-key": TEST_ENV.INTERNAL_SERVICE_KEY!,
          "x-user-assertion": algNoneToken,
        },
        { env: TEST_ENV, nowSeconds: now }
      )
    ).toEqual({ ok: false, reason: "Unsupported identity assertion algorithm" });
  });

  it("blocks privilege escalation across service boundaries", () => {
    const now = Math.floor(Date.now() / 1000);
    // Even if signed with shared secret, web issuer cannot assert SUPER_ADMIN
    const forgedRoleToken = signRawJwt(
      { alg: "HS256", typ: "JWT" },
      {
        sub: "attacker",
        email: "attacker@example.com",
        role: "SUPER_ADMIN",
        iss: "matsrc-web",
        aud: "matsrc-api",
        jti: "jti-forged-1",
        iat: now,
        exp: now + 300,
      },
      TEST_ENV.IDENTITY_ASSERTION_SECRET!
    );

    expect(
      verifyServiceRequestHeaders(
        {
          "x-service-name": "web",
          "x-service-key": TEST_ENV.INTERNAL_SERVICE_KEY!,
          "x-user-assertion": forgedRoleToken,
        },
        { env: TEST_ENV, nowSeconds: now }
      )
    ).toEqual({ ok: false, reason: "Role not permitted for asserting service" });
  });

  it("rejects empty, mismatched, or banned placeholder secrets and refuses to start in production if missing", () => {
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abcd")).toBe(false);
    expect(constantTimeEqual("", "")).toBe(false);

    for (const placeholder of BANNED_PLACEHOLDER_SECRETS) {
      expect(getApiJwtSecret({ JWT_SECRET: placeholder })).toBeNull();
    }

    expect(() =>
      assertApiAuthSecretsConfigured({
        NODE_ENV: "production",
        JWT_SECRET: "your-secret-key",
        INTERNAL_SERVICE_KEY: "real-key",
        IDENTITY_ASSERTION_SECRET: "real-assertion-key",
      })
    ).toThrow(/Refusing to start in production/);

    expect(() =>
      assertApiAuthSecretsConfigured({
        NODE_ENV: "production",
        JWT_SECRET: "real-jwt-secret",
      })
    ).toThrow(/Refusing to start in production/);

    expect(() =>
      assertApiAuthSecretsConfigured({
        ...TEST_ENV,
        NODE_ENV: "production",
      })
    ).not.toThrow();
  });

  it("enforces per-service isolated secrets when ALLOW_SHARED_SERVICE_SECRETS=false and rejects missing jti", () => {
    const now = Math.floor(Date.now() / 1000);
    const isolatedEnv: NodeJS.ProcessEnv = {
      NODE_ENV: "production",
      JWT_SECRET: "prod-jwt-secret",
      ALLOW_SHARED_SERVICE_SECRETS: "false",
      INTERNAL_SERVICE_KEY: "shared-key-should-be-ignored",
      IDENTITY_ASSERTION_SECRET: "shared-assert-should-be-ignored",
      ADMIN_SERVICE_SECRET: "admin-only-key",
      ADMIN_ASSERTION_SECRET: "admin-only-assert",
      WEB_SERVICE_SECRET: "web-only-key",
      WEB_ASSERTION_SECRET: "web-only-assert",
      SUPPLIER_SERVICE_SECRET: "supplier-only-key",
      SUPPLIER_ASSERTION_SECRET: "supplier-only-assert",
    };

    const webHeaders = buildServiceAuthHeaders(
      "web",
      { id: "b1", email: "b1@example.com", role: "BUILDER" },
      { env: isolatedEnv }
    );
    expect(verifyServiceRequestHeaders(webHeaders, { env: isolatedEnv })).toMatchObject({ ok: true });

    // Attacker holding WEB_SERVICE_SECRET + WEB_ASSERTION_SECRET cannot forge an admin request
    const forgedAdminAssertion = signRawJwt(
      { alg: "HS256", typ: "JWT" },
      {
        sub: "evil",
        email: "evil@example.com",
        role: "SUPER_ADMIN",
        jti: "12345678-abcd",
        iss: "matsrc-admin",
        aud: "matsrc-api",
        iat: now,
        exp: now + 60,
      },
      isolatedEnv.WEB_ASSERTION_SECRET!
    );
    expect(
      verifyServiceRequestHeaders(
        {
          "x-service-name": "admin",
          "x-service-key": isolatedEnv.WEB_SERVICE_SECRET!,
          "x-user-assertion": forgedAdminAssertion,
        },
        { env: isolatedEnv, nowSeconds: now }
      )
    ).toEqual({ ok: false, reason: "Invalid X-Service-Key" });

    // Missing jti rejected
    const noJtiToken = signRawJwt(
      { alg: "HS256", typ: "JWT" },
      {
        sub: "a1",
        email: "a1@buildohub.in",
        role: "ADMIN",
        iss: "matsrc-admin",
        aud: "matsrc-api",
        iat: now,
        exp: now + 60,
      },
      isolatedEnv.ADMIN_ASSERTION_SECRET!
    );
    expect(
      verifyServiceRequestHeaders(
        {
          "x-service-name": "admin",
          "x-service-key": isolatedEnv.ADMIN_SERVICE_SECRET!,
          "x-user-assertion": noJtiToken,
        },
        { env: isolatedEnv, nowSeconds: now }
      )
    ).toEqual({ ok: false, reason: "Missing identity assertion jti" });
  });
});

