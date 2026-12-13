import { describe, expect, it } from "vitest";
import { getTrustedClientIp } from "./client-ip";

describe("getTrustedClientIp", () => {
  it("prefers x-vercel-forwarded-for over client-supplied x-forwarded-for", () => {
    const headers = new Headers({
      "x-forwarded-for": "1.2.3.4",
      "x-vercel-forwarded-for": "203.0.113.9, 10.0.0.1",
    });

    expect(
      getTrustedClientIp(headers, null, {
        NODE_ENV: "production",
        VERCEL: "1",
        VERCEL_ENV: "production",
      } as NodeJS.ProcessEnv)
    ).toBe("203.0.113.9");
  });

  it("ignores spoofed x-forwarded-for on Vercel when x-vercel-forwarded-for is missing", () => {
    const headers = new Headers({
      "x-forwarded-for": "198.51.100.77",
    });

    expect(
      getTrustedClientIp(headers, null, {
        NODE_ENV: "production",
        VERCEL: "1",
        VERCEL_ENV: "production",
      } as NodeJS.ProcessEnv)
    ).toBeNull();
  });

  it("allows x-forwarded-for fallback in local dev/test when Vercel env is absent", () => {
    const headers = { "x-forwarded-for": "192.0.2.50, 127.0.0.1" };
    expect(
      getTrustedClientIp(headers, null, { NODE_ENV: "test" } as NodeJS.ProcessEnv)
    ).toBe("192.0.2.50");
  });
});

