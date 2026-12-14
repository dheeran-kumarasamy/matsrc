import { afterEach, describe, expect, it, vi } from "vitest";
import { callCentralizedOtpEndpoint, isCentralizedOtpEngineEnabled } from "./otp-centralized-client";
import { verifyServiceRequestHeaders } from "./service-auth";

const TEST_ENV: NodeJS.ProcessEnv = {
  NODE_ENV: "test",
  INTERNAL_SERVICE_KEY: "test-internal-service-key-0123456789",
  IDENTITY_ASSERTION_SECRET: "test-identity-assertion-secret-0123456789",
};

describe("otp-centralized-client", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("checks OTP_V2_CENTRALIZED_ENGINE flag strictly", () => {
    expect(isCentralizedOtpEngineEnabled({} as any)).toBe(false);
    expect(isCentralizedOtpEngineEnabled({ OTP_V2_CENTRALIZED_ENGINE: "false" } as any)).toBe(false);
    expect(isCentralizedOtpEngineEnabled({ OTP_V2_CENTRALIZED_ENGINE: "true" } as any)).toBe(true);
  });

  it("signs anonymous OTP relay requests with portal-scoped ServiceAuth headers and forwards clientIp", async () => {
    const prevKey = process.env.INTERNAL_SERVICE_KEY;
    const prevSecret = process.env.IDENTITY_ASSERTION_SECRET;
    process.env.INTERNAL_SERVICE_KEY = TEST_ENV.INTERNAL_SERVICE_KEY;
    process.env.IDENTITY_ASSERTION_SECRET = TEST_ENV.IDENTITY_ASSERTION_SECRET;

    try {
      let capturedHeaders: Record<string, string> = {};
      let capturedBody = "";
      const fakeFetch = vi.fn(async (_url: any, init: any) => {
        capturedHeaders = init.headers;
        capturedBody = init.body;
        return new Response(JSON.stringify({ ok: true, maskedTarget: "******3210" }), { status: 200 });
      }) as unknown as typeof fetch;

      const res = await callCentralizedOtpEndpoint({
        service: "supplier",
        backendUrl: "https://api.example.test/api",
        action: "send",
        clientIp: "198.51.100.22",
        body: { purpose: "LOGIN_OTP", channel: "whatsapp", identifier: "+919876543210" },
        fetchImpl: fakeFetch,
      });

      expect(res.ok).toBe(true);
      expect(res.status).toBe(200);
      expect(JSON.parse(capturedBody)).toMatchObject({
        purpose: "LOGIN_OTP",
        clientIp: "198.51.100.22",
      });

      const verified = verifyServiceRequestHeaders(capturedHeaders, { env: TEST_ENV });
      expect(verified).toMatchObject({
        ok: true,
        user: {
          serviceName: "supplier",
          role: "SUPPLIER",
          issuer: "matsrc-supplier",
        },
      });
    } finally {
      process.env.INTERNAL_SERVICE_KEY = prevKey;
      process.env.IDENTITY_ASSERTION_SECRET = prevSecret;
    }
  });

  it("fails closed with 503 if upstream OTP engine fetch throws", async () => {
    const prevKey = process.env.INTERNAL_SERVICE_KEY;
    const prevSecret = process.env.IDENTITY_ASSERTION_SECRET;
    process.env.INTERNAL_SERVICE_KEY = TEST_ENV.INTERNAL_SERVICE_KEY;
    process.env.IDENTITY_ASSERTION_SECRET = TEST_ENV.IDENTITY_ASSERTION_SECRET;

    try {
      const failingFetch = vi.fn(async () => {
        throw new Error("ECONNREFUSED");
      }) as unknown as typeof fetch;

      const res = await callCentralizedOtpEndpoint({
        service: "web",
        backendUrl: "https://api.example.test/api",
        action: "verify",
        clientIp: "198.51.100.1",
        body: { purpose: "LOGIN_OTP", identifier: "+919876543210", otp: "123456" },
        fetchImpl: failingFetch,
      });

      expect(res.ok).toBe(false);
      expect(res.status).toBe(503);
    } finally {
      process.env.INTERNAL_SERVICE_KEY = prevKey;
      process.env.IDENTITY_ASSERTION_SECRET = prevSecret;
    }
  });
});

