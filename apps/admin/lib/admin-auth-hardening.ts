import { createHash } from "crypto";
import { consumeSlidingWindowRateLimit, incrementFixedWindowCounter } from "@matsrc/db/lib/redis-rate-limit";
import { getAdminMfaEnforcementMode, isBreakGlassAdminEmail } from "./mfa-constants";
import { emitAdminSecurityAlert } from "./security-alerts";

const LOCKOUT_DURATIONS_MS = [5 * 60_000, 15 * 60_000, 60 * 60_000];
const FAILURE_WINDOW_MS = 60 * 60_000;
const LOCK_THRESHOLD = 5;

export function hashAdminEmailKey(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase(), "utf8").digest("hex").slice(0, 32);
}

export async function isAdminLoginBlocked(params: {
  email: string;
  ip: string;
  env?: NodeJS.ProcessEnv;
}): Promise<{ blocked: boolean; unavailable?: boolean }> {
  const emailHash = hashAdminEmailKey(params.email);
  const env = params.env ?? process.env;

  const [ipCheck, accountCheck, lockCheck] = await Promise.all([
    consumeSlidingWindowRateLimit({
      key: `admin:login:ip:${params.ip}`,
      limit: 20,
      windowMs: 15 * 60_000,
      failClosedOnOutage: true,
      env,
    }),
    consumeSlidingWindowRateLimit({
      key: `admin:login:${emailHash}`,
      limit: 12,
      windowMs: 15 * 60_000,
      failClosedOnOutage: true,
      env,
    }),
    // Probe lockout tier key (incrementing only on real failure in recordAdminLoginFailure;
    // here we check the active sliding window bucket with high limit to read hits or rely on lock backoff).
    consumeSlidingWindowRateLimit({
      key: `admin:login:lockprobe:${emailHash}`,
      limit: 1000,
      windowMs: 1000,
      failClosedOnOutage: true,
      env,
    }),
  ]);

  if (ipCheck.unavailable || accountCheck.unavailable || lockCheck.unavailable) {
    return { blocked: true, unavailable: true };
  }

  return { blocked: !ipCheck.allowed || !accountCheck.allowed };
}

export async function recordAdminLoginFailure(params: {
  email: string;
  ip: string;
  env?: NodeJS.ProcessEnv;
}): Promise<{ locked: boolean; lockoutMs: number; attempts: number }> {
  const emailHash = hashAdminEmailKey(params.email);
  const env = params.env ?? process.env;

  const res = await incrementFixedWindowCounter(
    `admin:login:failcount:${emailHash}`,
    FAILURE_WINDOW_MS,
    env,
    { failClosedOnOutage: true }
  );

  if (res.unavailable || res.totalHits < LOCK_THRESHOLD) {
    return { locked: false, lockoutMs: 0, attempts: res.totalHits };
  }

  const tierIdx = Math.min(res.totalHits - LOCK_THRESHOLD, LOCKOUT_DURATIONS_MS.length - 1);
  const lockoutMs = LOCKOUT_DURATIONS_MS[tierIdx];

  // Put pressure on the active login bucket for lockout duration so concurrent retries fail immediately.
  await incrementFixedWindowCounter(`admin:login:locked:${emailHash}`, lockoutMs, env, {
    failClosedOnOutage: false,
  });

  if (res.totalHits === LOCK_THRESHOLD || res.totalHits % 5 === 0) {
    await emitAdminSecurityAlert(
      {
        eventType: "ADMIN_LOGIN_LOCKOUT",
        severity: "P1",
        email: params.email,
        ip: params.ip,
        details: { attempts: res.totalHits, lockoutMinutes: Math.round(lockoutMs / 60_000) },
      },
      env
    );
  }

  return { locked: true, lockoutMs, attempts: res.totalHits };
}

export function resolveInitialAdminAuthFlags(params: {
  email?: string | null;
  mustRotatePassword?: boolean;
  mfaEnrolled: boolean;
  now?: number;
  env?: NodeJS.ProcessEnv;
}) {
  const env = params.env ?? process.env;
  const now = params.now ?? Date.now();
  const mode = getAdminMfaEnforcementMode(env);
  const mustRotatePassword = Boolean(params.mustRotatePassword);

  const mfaRequiredNow =
    mode === "required" || (mode === "grace" && params.mfaEnrolled);

  const mfaPending = mfaRequiredNow;
  const mfaVerifiedAt = mfaRequiredNow ? null : params.mfaEnrolled ? now : null;

  return {
    mustRotatePassword,
    mfaEnrolled: params.mfaEnrolled,
    mfaPending,
    mfaVerifiedAt,
    isBreakGlass: isBreakGlassAdminEmail(params.email, env),
  };
}

export function verifyAdminGoogleWorkspaceProfile(params: {
  profile?: { email?: string | null; email_verified?: boolean | null; hd?: string | null } | null;
  allowedDomain?: string | null;
}): { ok: true; email: string } | { ok: false; reason: string } {
  const domain = (params.allowedDomain || "buildohub.in").trim().toLowerCase();
  const email = (params.profile?.email || "").trim().toLowerCase();
  const hd = (params.profile?.hd || "").trim().toLowerCase();

  if (!email || !email.includes("@")) {
    return { ok: false, reason: "Missing email in Google profile" };
  }
  if (params.profile?.email_verified !== true) {
    return { ok: false, reason: "Google email is not verified" };
  }
  if (hd !== domain) {
    return { ok: false, reason: "Google Workspace domain mismatch" };
  }
  if (!email.endsWith(`@${domain}`)) {
    return { ok: false, reason: "Email domain is not allowed" };
  }
  return { ok: true, email };
}

