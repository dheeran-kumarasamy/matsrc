export type AdminMfaEnforcementMode = "optional" | "grace" | "required";

export const ADMIN_STEP_UP_TTL_SECONDS = 300;
export const ADMIN_WEBAUTHN_CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const ADMIN_INVITE_TTL_HOURS = 24;

export function getAdminMfaEnforcementMode(env: NodeJS.ProcessEnv = process.env): AdminMfaEnforcementMode {
  const raw = (env.ADMIN_MFA_ENFORCEMENT ?? "optional").trim().toLowerCase();
  if (raw === "required" || raw === "grace") return raw;
  return "optional";
}

export function isStepUpRequiredInNext(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.ADMIN_STEP_UP_ENFORCED === "true";
}

export function isStepUpFresh(
  stepUpVerifiedAt?: number | null,
  nowMs = Date.now(),
  maxAgeSeconds = ADMIN_STEP_UP_TTL_SECONDS
): boolean {
  if (typeof stepUpVerifiedAt !== "number" || !Number.isFinite(stepUpVerifiedAt)) {
    return false;
  }
  return stepUpVerifiedAt <= nowMs + 60_000 && nowMs - stepUpVerifiedAt <= maxAgeSeconds * 1000;
}

export function isBreakGlassAdminEmail(email?: string | null, env: NodeJS.ProcessEnv = process.env): boolean {
  const normalized = (email ?? "").trim().toLowerCase();
  if (!normalized) return false;
  const raw = env.ADMIN_BREAKGLASS_EMAILS ?? "";
  return raw
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
    .includes(normalized);
}

