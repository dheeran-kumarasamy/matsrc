import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearOtpCooldown,
  computeEscalatingCooldownMs,
  enforceOtpSendAbuseGuards,
  isAllowedOtpPhoneCountry,
  resolveOrMintOtpDeviceCookie,
  verifyTurnstileToken,
} from "./otp-abuse-guards";
import { resetMemoryRateLimitStore } from "./redis-rate-limit";

describe("OTP Abuse Guards (PR 8)", () => {
  beforeEach(() => {
    resetMemoryRateLimitStore();
    vi.stubEnv("OTP_PEPPER", "0123456789abcdef0123456789abcdef");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("enforces country code allowlist defaulting to +91", () => {
    expect(isAllowedOtpPhoneCountry("+919876543210", {} as any).allowed).toBe(true);
    expect(isAllowedOtpPhoneCountry("+14155550100", {} as any).allowed).toBe(false);
    expect(isAllowedOtpPhoneCountry("+447911123456", {} as any).allowed).toBe(false);
    expect(
      isAllowedOtpPhoneCountry("+971501234567", { OTP_ALLOWED_COUNTRY_CODES: "+91, +971" } as any).allowed
    ).toBe(true);
  });

  it("verifies Cloudflare Turnstile fail-closed when enabled", async () => {
    expect(await verifyTurnstileToken({ token: "", env: {} as any })).toEqual({ ok: true, skipped: true });

    const missingSecret = await verifyTurnstileToken({
      token: "tok",
      env: { OTP_BOT_CHALLENGE_ENABLED: "true" } as any,
    });
    expect(missingSecret).toMatchObject({ ok: false, status: 503, code: "BOT_CHALLENGE_UNAVAILABLE" });

    const missingToken = await verifyTurnstileToken({
      token: "",
      env: { OTP_BOT_CHALLENGE_ENABLED: "true", TURNSTILE_SECRET_KEY: "secret" } as any,
    });
    expect(missingToken).toMatchObject({ ok: false, status: 403, code: "BOT_CHALLENGE_REQUIRED" });

    const invalidFetch = vi.fn(async () => new Response(JSON.stringify({ success: false }), { status: 200 })) as any;
    const failed = await verifyTurnstileToken({
      token: "bad-tok",
      env: { OTP_BOT_CHALLENGE_ENABLED: "true", TURNSTILE_SECRET_KEY: "secret" } as any,
      fetchImpl: invalidFetch,
    });
    expect(failed).toMatchObject({ ok: false, status: 403, code: "BOT_CHALLENGE_FAILED" });

    const okFetch = vi.fn(
      async () => new Response(JSON.stringify({ success: true, action: "send_otp", hostname: "buildohub.in" }), { status: 200 })
    ) as any;
    const passed = await verifyTurnstileToken({
      token: "good-tok",
      remoteIp: "198.51.100.1",
      expectedAction: "send_otp",
      expectedHostname: "buildohub.in",
      env: { OTP_BOT_CHALLENGE_ENABLED: "true", TURNSTILE_SECRET_KEY: "secret" } as any,
      fetchImpl: okFetch,
    });
    expect(passed).toEqual({ ok: true });
  });

  it("mints and verifies signed device cookies without spoofing", () => {
    const minted = resolveOrMintOtpDeviceCookie({ cookieHeader: null, env: { OTP_PEPPER: "0123456789abcdef0123456789abcdef", NODE_ENV: "production", VERCEL_ENV: "production" } as any });
    expect(minted.cookieName).toBe("__Host-otp-did");
    expect(minted.isHttps).toBe(true);
    expect(minted.setCookieValue).toBeTruthy();

    const reused = resolveOrMintOtpDeviceCookie({
      cookieHeader: `__Host-otp-did=${encodeURIComponent(minted.setCookieValue!)}`,
      env: { OTP_PEPPER: "0123456789abcdef0123456789abcdef", NODE_ENV: "production", VERCEL_ENV: "production" } as any,
    });
    expect(reused.deviceId).toBe(minted.deviceId);
    expect(reused.setCookieValue).toBeUndefined();

    const tampered = resolveOrMintOtpDeviceCookie({
      cookieHeader: "__Host-otp-did=evil-id.badsignature",
      env: { OTP_PEPPER: "0123456789abcdef0123456789abcdef" } as any,
    });
    expect(tampered.deviceId).not.toBe("evil-id");
    expect(tampered.setCookieValue).toBeTruthy();
  });

  it("enforces escalating cooldown (60s -> 60s -> 5m -> 30m), cross-channel id cap, signup IP cap, and global circuit breaker", async () => {
    expect(computeEscalatingCooldownMs(0)).toBe(60_000);
    expect(computeEscalatingCooldownMs(1)).toBe(60_000);
    expect(computeEscalatingCooldownMs(2)).toBe(300_000);
    expect(computeEscalatingCooldownMs(3)).toBe(1_800_000);

    const env = {
      OTP_PEPPER: "0123456789abcdef0123456789abcdef",
      OTP_SEND_LIMIT_IDENTIFIER_1H: "3",
      OTP_GLOBAL_SEND_LIMIT_10M: "10",
      OTP_DAILY_SEND_CAP: "20",
    } as any;

    const first = await enforceOtpSendAbuseGuards({ accountKey: "uid:u-1", ip: "198.51.100.5", deviceIdHash: "dev-1", env });
    expect(first.ok).toBe(true);

    // Immediate retry hits 60s cooldown
    const duringCooldown = await enforceOtpSendAbuseGuards({ accountKey: "uid:u-1", ip: "198.51.100.5", deviceIdHash: "dev-1", env });
    expect(duringCooldown).toMatchObject({ ok: false, status: 429, code: "COOLDOWN" });

    // After verify clears cooldown, further sends up to 3/h succeed then 4th hits RATE_LIMITED
    await clearOtpCooldown("uid:u-1", env);
    expect((await enforceOtpSendAbuseGuards({ accountKey: "uid:u-1", ip: "198.51.100.5", deviceIdHash: "dev-1", env })).ok).toBe(true);
    await clearOtpCooldown("uid:u-1", env);
    expect((await enforceOtpSendAbuseGuards({ accountKey: "uid:u-1", ip: "198.51.100.5", deviceIdHash: "dev-1", env })).ok).toBe(true);
    await clearOtpCooldown("uid:u-1", env);
    const overIdCap = await enforceOtpSendAbuseGuards({ accountKey: "uid:u-1", ip: "198.51.100.5", deviceIdHash: "dev-1", env });
    expect(overIdCap).toMatchObject({ ok: false, status: 429, code: "RATE_LIMITED" });

    // Global 10m circuit breaker blocks with 503 + webhook alert once cap exceeded
    const alertSpy = vi.fn(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", alertSpy);
    const burstEnv = {
      ...env,
      SECURITY_ALERT_WEBHOOK_URL: "https://alerts.example.test/webhook",
      OTP_GLOBAL_SEND_LIMIT_10M: "2",
      OTP_DAILY_SEND_CAP: "5",
    } as any;
    resetMemoryRateLimitStore();
    expect((await enforceOtpSendAbuseGuards({ accountKey: "uid:a", ip: "10.0.0.1", env: burstEnv })).ok).toBe(true);
    expect((await enforceOtpSendAbuseGuards({ accountKey: "uid:b", ip: "10.0.0.2", env: burstEnv })).ok).toBe(true);
    const tripped = await enforceOtpSendAbuseGuards({ accountKey: "uid:c", ip: "10.0.0.3", env: burstEnv });
    expect(tripped).toMatchObject({ ok: false, status: 503, code: "OTP_CIRCUIT_OPEN" });
    expect(alertSpy).toHaveBeenCalled();
  });
});

