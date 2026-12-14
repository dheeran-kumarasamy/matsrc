import { createHmac, randomInt, randomUUID } from "crypto";
import { getOtpPepper, hashOtpIdentifier, constantTimeHashEqual } from "./otp-challenge";
import {
  consumeSlidingWindowRateLimit,
  getFixedWindowCount,
  incrementFixedWindowCounter,
  resetFixedWindowCounter,
} from "./redis-rate-limit";
import { dispatchSecurityAlert } from "./security-alert-webhook";

const ONE_HOUR_MS = 60 * 60 * 1000;
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
const TEN_MINUTES_MS = 10 * 60 * 1000;

function readPositiveInt(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const parsed = Number(env[key]);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

export function isOtpEnumerationParityEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.OTP_ENUMERATION_PARITY === "true";
}

export function isOtpBotChallengeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.OTP_BOT_CHALLENGE_ENABLED === "true";
}

export function isAllowedOtpPhoneCountry(
  phoneE164: string,
  env: NodeJS.ProcessEnv = process.env
): { allowed: boolean; allowedCodes: string[] } {
  const raw = env.OTP_ALLOWED_COUNTRY_CODES?.trim() || "+91";
  const allowedCodes = raw
    .split(",")
    .map((code) => code.trim())
    .filter(Boolean)
    .map((code) => (code.startsWith("+") ? code : `+${code}`));

  if (allowedCodes.includes("*")) {
    return { allowed: true, allowedCodes };
  }

  const normalized = phoneE164.trim();
  const allowed = allowedCodes.some((prefix) => normalized.startsWith(prefix));
  return { allowed, allowedCodes };
}

export type TurnstileVerifyResult =
  | { ok: true; skipped?: boolean }
  | { ok: false; status: 403 | 503; code: string; message: string };

export async function verifyTurnstileToken(params: {
  token?: string | null;
  remoteIp?: string | null;
  expectedAction?: string | null;
  expectedHostname?: string | null;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}): Promise<TurnstileVerifyResult> {
  const env = params.env ?? process.env;
  if (!isOtpBotChallengeEnabled(env)) {
    return { ok: true, skipped: true };
  }

  const secret = env.TURNSTILE_SECRET_KEY?.trim();
  if (!secret) {
    return {
      ok: false,
      status: 503,
      code: "BOT_CHALLENGE_UNAVAILABLE",
      message: "Verification service temporarily unavailable.",
    };
  }

  const token = typeof params.token === "string" ? params.token.trim() : "";
  if (!token) {
    return {
      ok: false,
      status: 403,
      code: "BOT_CHALLENGE_REQUIRED",
      message: "Complete the human verification check and try again.",
    };
  }

  const fetcher = params.fetchImpl ?? fetch;
  try {
    const body = new URLSearchParams();
    body.set("secret", secret);
    body.set("response", token);
    if (params.remoteIp && params.remoteIp !== "unknown") {
      body.set("remoteip", params.remoteIp);
    }

    const response = await fetcher("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: AbortSignal.timeout(3000),
      cache: "no-store",
    });
    if (!response.ok) {
      return {
        ok: false,
        status: 503,
        code: "BOT_CHALLENGE_UNAVAILABLE",
        message: "Verification service temporarily unavailable.",
      };
    }
    const data = (await response.json().catch(() => null)) as {
      success?: boolean;
      action?: string;
      hostname?: string;
    } | null;

    if (!data?.success) {
      return {
        ok: false,
        status: 403,
        code: "BOT_CHALLENGE_FAILED",
        message: "Human verification failed. Please retry.",
      };
    }

    if (params.expectedAction && data.action && data.action !== params.expectedAction) {
      return {
        ok: false,
        status: 403,
        code: "BOT_CHALLENGE_FAILED",
        message: "Human verification check mismatch.",
      };
    }

    if (params.expectedHostname && data.hostname && data.hostname !== params.expectedHostname) {
      return {
        ok: false,
        status: 403,
        code: "BOT_CHALLENGE_FAILED",
        message: "Human verification host mismatch.",
      };
    }

    return { ok: true };
  } catch {
    return {
      ok: false,
      status: 503,
      code: "BOT_CHALLENGE_UNAVAILABLE",
      message: "Verification service temporarily unavailable.",
    };
  }
}

export function getOtpDeviceCookieName(env: NodeJS.ProcessEnv = process.env): string {
  const isProd = env.VERCEL_ENV === "production" || (env.NODE_ENV === "production" && env.VERCEL_ENV !== "preview");
  return isProd ? "__Host-otp-did" : "matsrc-otp-did";
}

function signDeviceToken(deviceId: string, env: NodeJS.ProcessEnv = process.env): string {
  const sig = createHmac("sha256", getOtpPepper(env)).update(`otp-did:${deviceId}`, "utf8").digest("hex").slice(0, 32);
  return `${deviceId}.${sig}`;
}

export function verifySignedOtpDeviceToken(rawToken?: string | null, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!rawToken || typeof rawToken !== "string") return null;
  const parts = rawToken.trim().split(".");
  if (parts.length !== 2) return null;
  const [deviceId, sig] = parts;
  if (!deviceId || deviceId.length < 8 || !sig) return null;
  const expected = signDeviceToken(deviceId, env).split(".")[1];
  return constantTimeHashEqual(sig, expected) ? deviceId : null;
}

export function resolveOrMintOtpDeviceCookie(params: {
  cookieHeader?: string | null;
  env?: NodeJS.ProcessEnv;
}): {
  deviceId: string;
  deviceIdHash: string;
  cookieName: string;
  setCookieValue?: string;
  isHttps: boolean;
} {
  const env = params.env ?? process.env;
  const cookieName = getOtpDeviceCookieName(env);
  const isHttps = cookieName.startsWith("__Host-");
  let existingRaw: string | null = null;

  if (params.cookieHeader) {
    for (const part of params.cookieHeader.split(";")) {
      const eq = part.indexOf("=");
      if (eq <= 0) continue;
      const name = part.slice(0, eq).trim();
      if (name === cookieName || name === "matsrc-otp-did" || name === "__Host-otp-did") {
        existingRaw = decodeURIComponent(part.slice(eq + 1).trim());
        break;
      }
    }
  }

  const verified = verifySignedOtpDeviceToken(existingRaw, env);
  if (verified) {
    return {
      deviceId: verified,
      deviceIdHash: hashOtpIdentifier(verified, "otp-device", env),
      cookieName,
      isHttps,
    };
  }

  const freshId = randomUUID();
  return {
    deviceId: freshId,
    deviceIdHash: hashOtpIdentifier(freshId, "otp-device", env),
    cookieName,
    setCookieValue: signDeviceToken(freshId, env),
    isHttps,
  };
}

export function computeEscalatingCooldownMs(priorSendCountInStepWindow: number): number {
  if (priorSendCountInStepWindow <= 1) return 60 * 1000; // 1st & 2nd resend: 60s
  if (priorSendCountInStepWindow === 2) return 5 * 60 * 1000; // 3rd: 5m
  return 30 * 60 * 1000; // 4th+: 30m
}

export type OtpSendAbuseGuardResult =
  | { ok: true; cooldownTtlMs: number }
  | {
      ok: false;
      status: 429 | 503;
      code: "COOLDOWN" | "RATE_LIMITED" | "OTP_CIRCUIT_OPEN" | "OTP_DAILY_CAP_REACHED" | "UNAVAILABLE";
      message: string;
      retryAfterMs?: number;
      alertEvent?: "OTP_CIRCUIT_OPEN" | "OTP_DAILY_CAP_80_PERCENT" | "OTP_DAILY_CAP_REACHED";
    };

export async function enforceOtpSendAbuseGuards(params: {
  accountKey: string;
  ip?: string | null;
  deviceIdHash?: string | null;
  intent?: "login" | "signup";
  now?: number;
  env?: NodeJS.ProcessEnv;
}): Promise<OtpSendAbuseGuardResult> {
  const env = params.env ?? process.env;
  const now = params.now ?? Date.now();
  const ipTracker = params.ip?.trim() || "unknown";
  const accountKey = params.accountKey.trim().toLowerCase();

  // 1. Check active escalating cooldown (cross-channel)
  const cooldownActive = await getFixedWindowCount(`otp:cd:until:${accountKey}`, env, {
    failClosedOnOutage: true,
  });
  if (cooldownActive.unavailable) {
    return {
      ok: false,
      status: 503,
      code: "UNAVAILABLE",
      message: "Verification service temporarily unavailable.",
    };
  }
  if (cooldownActive.totalHits > 0) {
    return {
      ok: false,
      status: 429,
      code: "COOLDOWN",
      message: "Please wait before requesting another verification code.",
      retryAfterMs: cooldownActive.timeToExpireMs,
    };
  }

  // 2. Check signup IP limit when intent=signup
  if (params.intent === "signup") {
    const signupCap = readPositiveInt(env, "OTP_SIGNUP_LIMIT_IP_1H", 3);
    const signupLimit = await consumeSlidingWindowRateLimit({
      key: `otp:signup-ip:${ipTracker}`,
      limit: signupCap,
      windowMs: ONE_HOUR_MS,
      now,
      env,
      failClosedOnOutage: true,
    });
    if (signupLimit.unavailable) {
      return {
        ok: false,
        status: 503,
        code: "UNAVAILABLE",
        message: "Verification service temporarily unavailable.",
      };
    }
    if (!signupLimit.allowed) {
      return {
        ok: false,
        status: 429,
        code: "RATE_LIMITED",
        message: "Too many sign-up verification attempts. Please try again later.",
        retryAfterMs: signupLimit.retryAfterMs,
      };
    }
  }

  // 3. Cross-channel identifier, IP, and device quotas
  const id1hCap = readPositiveInt(env, "OTP_SEND_LIMIT_IDENTIFIER_1H", 3);
  const id24hCap = readPositiveInt(env, "OTP_SEND_LIMIT_IDENTIFIER_24H", 10);
  const ip1hCap = readPositiveInt(env, "OTP_SEND_LIMIT_IP_1H", 10);
  const ip24hCap = readPositiveInt(env, "OTP_SEND_LIMIT_IP_24H", 30);
  const dev1hCap = readPositiveInt(env, "OTP_SEND_LIMIT_DEVICE_1H", 5);

  const checks = [
    consumeSlidingWindowRateLimit({
      key: `otp:send:id1h:${accountKey}`,
      limit: id1hCap,
      windowMs: ONE_HOUR_MS,
      now,
      env,
      failClosedOnOutage: true,
    }),
    consumeSlidingWindowRateLimit({
      key: `otp:send:id24h:${accountKey}`,
      limit: id24hCap,
      windowMs: TWENTY_FOUR_HOURS_MS,
      now,
      env,
      failClosedOnOutage: true,
    }),
    consumeSlidingWindowRateLimit({
      key: `otp:send:ip1h:${ipTracker}`,
      limit: ip1hCap,
      windowMs: ONE_HOUR_MS,
      now,
      env,
      failClosedOnOutage: true,
    }),
    consumeSlidingWindowRateLimit({
      key: `otp:send:ip24h:${ipTracker}`,
      limit: ip24hCap,
      windowMs: TWENTY_FOUR_HOURS_MS,
      now,
      env,
      failClosedOnOutage: true,
    }),
  ];

  if (params.deviceIdHash) {
    checks.push(
      consumeSlidingWindowRateLimit({
        key: `otp:send:dev1h:${params.deviceIdHash}`,
        limit: dev1hCap,
        windowMs: ONE_HOUR_MS,
        now,
        env,
        failClosedOnOutage: true,
      })
    );
  }

  const quotaResults = await Promise.all(checks);
  if (quotaResults.some((r) => r.unavailable)) {
    return {
      ok: false,
      status: 503,
      code: "UNAVAILABLE",
      message: "Verification service temporarily unavailable.",
    };
  }

  const exceeded = quotaResults.find((r) => !r.allowed);
  if (exceeded) {
    return {
      ok: false,
      status: 429,
      code: "RATE_LIMITED",
      message: "Too many verification requests. Please try again later.",
      retryAfterMs: exceeded.retryAfterMs,
    };
  }

  // 4. Global 10-minute circuit breaker + daily cap (unless emergency bypass configured)
  if (env.OTP_CIRCUIT_BYPASS !== "true") {
    const global10mCap = readPositiveInt(env, "OTP_GLOBAL_SEND_LIMIT_10M", 300);
    const dailyCap = readPositiveInt(env, "OTP_DAILY_SEND_CAP", 2000);
    const utcDay = new Date(now).toISOString().slice(0, 10);

    const [global10m, daily] = await Promise.all([
      incrementFixedWindowCounter("otp:global:10m", TEN_MINUTES_MS, env, { failClosedOnOutage: true }),
      incrementFixedWindowCounter(`otp:global:day:${utcDay}`, TWENTY_FOUR_HOURS_MS, env, { failClosedOnOutage: true }),
    ]);

    if (global10m.unavailable || daily.unavailable) {
      return {
        ok: false,
        status: 503,
        code: "UNAVAILABLE",
        message: "Verification service temporarily unavailable.",
      };
    }

    if (global10m.totalHits > global10mCap) {
      const alertOnce = await incrementFixedWindowCounter("otp:alert:circuit10m", TEN_MINUTES_MS, env);
      if (alertOnce.totalHits === 1) {
        await dispatchSecurityAlert(
          {
            source: "matsrc-otp",
            severity: "P0",
            eventType: "OTP_CIRCUIT_OPEN",
            details: { totalHits10m: global10m.totalHits, cap10m: global10mCap },
          },
          env
        );
      }
      return {
        ok: false,
        status: 503,
        code: "OTP_CIRCUIT_OPEN",
        message: "Verification service temporarily unavailable.",
        alertEvent: "OTP_CIRCUIT_OPEN",
      };
    }

    const warn80At = Math.max(1, Math.floor(dailyCap * 0.8));
    if (daily.totalHits >= warn80At) {
      const warnOnce = await incrementFixedWindowCounter(`otp:alert:day80:${utcDay}`, TWENTY_FOUR_HOURS_MS, env);
      if (warnOnce.totalHits === 1) {
        await dispatchSecurityAlert(
          {
            source: "matsrc-otp",
            severity: "P1",
            eventType: "OTP_DAILY_CAP_80_PERCENT",
            details: { totalHitsDay: daily.totalHits, dailyCap },
          },
          env
        );
      }
    }

    if (daily.totalHits > dailyCap) {
      const capOnce = await incrementFixedWindowCounter(`otp:alert:day100:${utcDay}`, TWENTY_FOUR_HOURS_MS, env);
      if (capOnce.totalHits === 1) {
        await dispatchSecurityAlert(
          {
            source: "matsrc-otp",
            severity: "P0",
            eventType: "OTP_DAILY_CAP_REACHED",
            details: { totalHitsDay: daily.totalHits, dailyCap },
          },
          env
        );
      }
      return {
        ok: false,
        status: 503,
        code: "OTP_DAILY_CAP_REACHED",
        message: "Verification service temporarily unavailable.",
        alertEvent: "OTP_DAILY_CAP_REACHED",
      };
    }
  }

  // 5. Record next escalating cooldown step (reset when OTP verifies)
  const stepCounter = await incrementFixedWindowCounter(`otp:cd:step:${accountKey}`, TWENTY_FOUR_HOURS_MS, env);
  const cooldownTtlMs = computeEscalatingCooldownMs(stepCounter.totalHits - 1);
  await incrementFixedWindowCounter(`otp:cd:until:${accountKey}`, cooldownTtlMs, env);

  return { ok: true, cooldownTtlMs };
}

export async function clearOtpCooldown(accountKey: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const key = accountKey.trim().toLowerCase();
  await Promise.all([
    resetFixedWindowCounter(`otp:cd:until:${key}`, env),
    resetFixedWindowCounter(`otp:cd:step:${key}`, env),
  ]);
}

export async function checkAndRecordOtpDeviceIp(params: {
  accountKey: string;
  ip?: string | null;
  env?: NodeJS.ProcessEnv;
}): Promise<{ isNewIp: boolean }> {
  const ip = params.ip?.trim();
  if (!ip || ip === "unknown") return { isNewIp: false };
  const env = params.env ?? process.env;
  const ipKey = hashOtpIdentifier(`${params.accountKey.trim().toLowerCase()}:${ip}`, "otp-known-ip", env);
  const existing = await getFixedWindowCount(`otp:known-ip:${ipKey}`, env);
  await incrementFixedWindowCounter(`otp:known-ip:${ipKey}`, 90 * TWENTY_FOUR_HOURS_MS, env);
  // First seen when count was 0
  return { isNewIp: existing.totalHits === 0 };
}

export async function ensureConstantResponseFloor(
  startedAtMs: number,
  floorMs = 180,
  jitterMaxMs = 120
): Promise<void> {
  const targetMs = floorMs + (jitterMaxMs > 0 ? randomInt(0, jitterMaxMs + 1) : 0);
  const elapsed = Date.now() - startedAtMs;
  if (elapsed < targetMs) {
    await new Promise((resolve) => setTimeout(resolve, targetMs - elapsed));
  }
}

