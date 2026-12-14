import { ADMIN_STEP_UP_TTL_SECONDS, isStepUpFresh, isStepUpRequiredInNext } from "./mfa-constants";

export type StepUpSessionUser = {
  id?: string;
  email?: string | null;
  name?: string | null;
  role?: string | null;
  adminRoles?: string[];
  sessionId?: string | null;
  mfaVerifiedAt?: number | null;
  stepUpVerifiedAt?: number | null;
};

export type StepUpCheckResult =
  | { ok: true; user: StepUpSessionUser }
  | { ok: false; status: 401 | 403; body: { error: string; message: string; code: string } };

export async function verifyNextStepUpAccess(
  user: StepUpSessionUser | null | undefined,
  options?: {
    requireSuperAdmin?: boolean;
    fetchServerSession?: (sessionId: string) => Promise<{ lastStepUpAt?: number | null; revoked?: boolean } | null>;
    prisma?: { adminSession?: { findUnique: (args: any) => Promise<any> } };
    nowMs?: number;
    maxAgeSeconds?: number;
    env?: NodeJS.ProcessEnv;
  }
): Promise<StepUpCheckResult> {
  const env = options?.env ?? process.env;
  if (!user?.email) {
    return {
      ok: false,
      status: 401,
      body: { error: "Unauthorized", message: "Unauthorized", code: "UNAUTHORIZED" },
    };
  }

  const role = (user.role ?? "").trim().toUpperCase();
  if (role !== "ADMIN" && role !== "SUPER_ADMIN") {
    return {
      ok: false,
      status: 403,
      body: { error: "Forbidden", message: "Forbidden", code: "FORBIDDEN" },
    };
  }

  if (options?.requireSuperAdmin && role !== "SUPER_ADMIN") {
    return {
      ok: false,
      status: 403,
      body: {
        error: "Only SUPER_ADMIN may perform this action",
        message: "Only SUPER_ADMIN may perform this action",
        code: "FORBIDDEN",
      },
    };
  }

  if (!isStepUpRequiredInNext(env)) {
    return { ok: true, user };
  }

  const nowMs = options?.nowMs ?? Date.now();
  const maxAgeSeconds = options?.maxAgeSeconds ?? ADMIN_STEP_UP_TTL_SECONDS;
  let stepUpMs = user.stepUpVerifiedAt ?? null;

  if (!isStepUpFresh(stepUpMs, nowMs, maxAgeSeconds) && user.sessionId) {
    if (options?.fetchServerSession) {
      const remote = await options.fetchServerSession(user.sessionId).catch(() => null);
      if (remote && !remote.revoked && typeof remote.lastStepUpAt === "number") {
        stepUpMs = remote.lastStepUpAt;
      }
    } else if (options?.prisma?.adminSession) {
      try {
        const serverSession = await options.prisma.adminSession.findUnique({
          where: { id: user.sessionId },
          select: { lastStepUpAt: true, revokedAt: true },
        });
        if (serverSession && !serverSession.revokedAt && serverSession.lastStepUpAt) {
          stepUpMs = new Date(serverSession.lastStepUpAt).getTime();
        }
      } catch {
        // Ignore missing-table fallback if AdminSession table is unavailable.
      }
    }
  }

  if (!isStepUpFresh(stepUpMs, nowMs, maxAgeSeconds)) {
    return {
      ok: false,
      status: 403,
      body: {
        error: "MFA step-up verification within the last 5 minutes is required",
        message: "MFA step-up verification within the last 5 minutes is required",
        code: "STEP_UP_REQUIRED",
      },
    };
  }

  return { ok: true, user };
}
