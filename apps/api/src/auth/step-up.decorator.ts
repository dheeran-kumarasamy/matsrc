import { SetMetadata } from "@nestjs/common";

export const STEP_UP_MAX_AGE_SECONDS_KEY = "stepUpMaxAgeSeconds";

/**
 * Requires an admin session with a fresh MFA step-up timestamp (`stepUpVerifiedAt`)
 * verified within `maxAgeSeconds` (default 300 seconds / 5 minutes) when
 * `ADMIN_STEP_UP_ENFORCED === "true"`.
 */
export const RequireStepUp = (maxAgeSeconds = 300) =>
  SetMetadata(STEP_UP_MAX_AGE_SECONDS_KEY, maxAgeSeconds);

