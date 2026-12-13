export type ValidationResult = {
  valid: boolean;
  reason?: string;
};

export type BreachedPasswordCheckResult = {
  safe: boolean;
  breached?: boolean;
  count?: number;
  skippedRemoteCheck?: boolean;
  reason?: string;
};

const COMMON_WEAK_PASSWORDS = new Set([
  "password123456",
  "admin123456789",
  "buildohub12345",
  "buildohub@2026",
  "qwerty12345678",
  "letmein1234567",
  "welcome1234567",
  "changeme123456",
  "12345678901234",
]);

export function validateStrongPassword(
  password: string,
  context?: { email?: string | null; name?: string | null }
): ValidationResult {
  if (!password || password.length < 14) {
    return { valid: false, reason: "Password must be at least 14 characters long" };
  }
  if (password.length > 128) {
    return { valid: false, reason: "Password must not exceed 128 characters" };
  }

  let classes = 0;
  if (/[a-z]/.test(password)) classes += 1;
  if (/[A-Z]/.test(password)) classes += 1;
  if (/\d/.test(password)) classes += 1;
  if (/[^a-zA-Z0-9]/.test(password)) classes += 1;
  if (classes < 3) {
    return {
      valid: false,
      reason: "Password must contain at least 3 of: lowercase, uppercase, digits, and symbols",
    };
  }

  const lower = password.toLowerCase();
  if (COMMON_WEAK_PASSWORDS.has(lower)) {
    return { valid: false, reason: "Password is too common" };
  }

  const localEmail = (context?.email || "").split("@")[0]?.toLowerCase() ?? "";
  if (localEmail.length >= 4 && lower.includes(localEmail)) {
    return { valid: false, reason: "Password must not contain your email address" };
  }

  const normalizedName = (context?.name || "").trim().toLowerCase();
  if (normalizedName.length >= 4 && lower.includes(normalizedName)) {
    return { valid: false, reason: "Password must not contain your name" };
  }

  return { valid: true };
}

export async function checkBreachedPassword(
  password: string,
  fetchImpl: typeof fetch = fetch
): Promise<BreachedPasswordCheckResult> {
  const { createHash } = await import("crypto");
  const sha1 = createHash("sha1").update(password, "utf8").digest("hex").toUpperCase();
  const prefix = sha1.slice(0, 5);
  const suffix = sha1.slice(5);

  try {
    const response = await fetchImpl(`https://api.pwnedpasswords.com/range/${prefix}`, {
      headers: {
        "Add-Padding": "true",
        "User-Agent": "Buildohub-Admin-PasswordPolicy",
      },
      signal: AbortSignal.timeout(2500),
      cache: "no-store",
    });

    if (!response.ok) {
      return { safe: true, skippedRemoteCheck: true };
    }

    const text = await response.text();
    for (const line of text.split(/\r?\n/)) {
      const [candidateSuffix, countStr] = line.trim().split(":");
      if (candidateSuffix?.toUpperCase() === suffix) {
        const count = Number(countStr || "0");
        if (count > 0) {
          return {
            safe: false,
            breached: true,
            count,
            reason: "This password has appeared in a public data breach. Please choose a unique password.",
          };
        }
      }
    }

    return { safe: true, breached: false };
  } catch {
    // Fail-soft on HIBP network timeout so admin onboarding/password reset
    // does not break if pwnedpasswords.com is unreachable; local checks still ran.
    return { safe: true, skippedRemoteCheck: true };
  }
}

