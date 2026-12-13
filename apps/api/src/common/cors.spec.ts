import { describe, expect, it } from "vitest";
import { createCorsOptions, getAllowedCorsOrigins } from "./cors";

function evalOrigin(corsOptions: ReturnType<typeof createCorsOptions>, origin: string | undefined): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const fn = corsOptions.origin as (
      origin: string | undefined,
      cb: (err: Error | null, allow?: boolean) => void
    ) => void;
    fn(origin, (err, allow) => {
      if (err) reject(err);
      else resolve(Boolean(allow));
    });
  });
}

describe("API CORS configuration", () => {
  it("allows only the three app domains (plus configured UAT/portal origins) in production", async () => {
    const options = createCorsOptions({
      NODE_ENV: "production",
      VERCEL_ENV: "production",
    });

    expect(await evalOrigin(options, "https://buildohub.in")).toBe(true);
    expect(await evalOrigin(options, "https://admin.buildohub.in")).toBe(true);
    expect(await evalOrigin(options, "https://supplier.buildohub.in")).toBe(true);
    expect(await evalOrigin(options, "https://web-sable-nine-97.vercel.app")).toBe(true);
    expect(await evalOrigin(options, "https://matsrc-admin.vercel.app")).toBe(true);
    expect(await evalOrigin(options, "https://matsrc-supplier.vercel.app")).toBe(true);

    // Reject arbitrary external origins and localhost in production
    expect(await evalOrigin(options, "https://evil.example.com")).toBe(false);
    expect(await evalOrigin(options, "https://buildohub.in.evil.com")).toBe(false);
    expect(await evalOrigin(options, "http://localhost:3000")).toBe(false);
    expect(await evalOrigin(options, "null")).toBe(false);

    // Server-to-server requests without an Origin header remain unaffected
    expect(await evalOrigin(options, undefined)).toBe(true);
  });

  it("allows localhost origins only in non-production and ignores wildcard * in CORS_ALLOWED_ORIGINS", () => {
    const devOrigins = getAllowedCorsOrigins({
      NODE_ENV: "development",
      CORS_ALLOWED_ORIGINS: "*,https://custom-preview.buildohub.in/some/path",
    });
    expect(devOrigins.has("http://localhost:3000")).toBe(true);
    expect(devOrigins.has("https://custom-preview.buildohub.in")).toBe(true);
    expect(devOrigins.has("*")).toBe(false);
  });
});

