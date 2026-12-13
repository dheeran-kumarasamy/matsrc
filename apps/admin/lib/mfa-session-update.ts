import { prisma } from "@matsrc/db";
import { consumeSlidingWindowRateLimit } from "@matsrc/db/lib/redis-rate-limit";
import { auth } from "@/auth";
import { consumeRecoveryCode, decryptMfaSecret, verifyTotpCode, type RecoveryCodeRecord } from "./mfa-crypto";
import { getWebAuthnConfig, verifyAuthenticationResponse } from "./webauthn";

export type AuthenticatedAdminSession = {
  userId: string;
  email: string;
  role: string;
  sessionId: string | null;
};

export async function requireAuthenticatedAdminForMfa(): Promise<
  | { ok: true; admin: AuthenticatedAdminSession }
  | { ok: false; status: 401 | 403; body: { message: string } }
> {
  const session = await auth();
  const user = session?.user as
    | { id?: string; email?: string | null; role?: string; sessionId?: string | null }
    | undefined;

  if (!user?.email || !user?.id) {
    return { ok: false, status: 401, body: { message: "Unauthorized" } };
  }
  if (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN") {
    return { ok: false, status: 403, body: { message: "Forbidden" } };
  }

  return {
    ok: true,
    admin: {
      userId: user.id,
      email: user.email,
      role: user.role,
      sessionId: user.sessionId ?? null,
    },
  };
}

export async function checkMfaAttemptRateLimit(userId: string): Promise<{
  allowed: boolean;
  unavailable?: boolean;
}> {
  const res = await consumeSlidingWindowRateLimit({
    key: `admin:mfa:verify:${userId}`,
    limit: 10,
    windowMs: 5 * 60_000,
    failClosedOnOutage: true,
  });
  return { allowed: res.allowed && !res.unavailable, unavailable: res.unavailable };
}

export async function stampAdminSessionMfa(params: {
  sessionId: string | null;
  markMfaVerified?: boolean;
  markStepUpVerified?: boolean;
  now?: number;
}): Promise<{ mfaVerifiedAt: number | null; stepUpVerifiedAt: number | null }> {
  const now = params.now ?? Date.now();
  const timestamp = new Date(now);
  const mfaVerifiedAt = params.markMfaVerified ? now : null;
  const stepUpVerifiedAt = params.markStepUpVerified ? now : null;

  if (params.sessionId) {
    await prisma.adminSession
      .updateMany({
        where: { id: params.sessionId, revokedAt: null },
        data: {
          ...(params.markMfaVerified ? { mfaVerifiedAt: timestamp } : {}),
          ...(params.markStepUpVerified ? { lastStepUpAt: timestamp } : {}),
          lastActivityAt: timestamp,
        },
      })
      .catch(() => {});
  }

  return { mfaVerifiedAt, stepUpVerifiedAt };
}

export async function verifyExistingAdminFactor(params: {
  userId: string;
  method: "totp" | "webauthn" | "recovery";
  code?: string;
  credential?: any;
  headers?: { get?: (name: string) => string | null } | null;
}): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  const rl = await checkMfaAttemptRateLimit(params.userId);
  if (rl.unavailable) {
    return { ok: false, status: 503, message: "Rate limit store unavailable" };
  }
  if (!rl.allowed) {
    return { ok: false, status: 429, message: "Too many MFA attempts. Wait 5 minutes and try again." };
  }

  const cred = await prisma.adminCredential.findUnique({
    where: { userId: params.userId },
  });
  if (!cred) {
    return { ok: false, status: 400, message: "Admin credential not found" };
  }

  if (params.method === "totp") {
    if (!cred.totpSecretEncrypted || !cred.totpEnabledAt) {
      return { ok: false, status: 400, message: "TOTP authenticator is not enabled" };
    }
    const secret = decryptMfaSecret(cred.totpSecretEncrypted);
    const verified = verifyTotpCode({
      secret,
      code: params.code || "",
      lastStepUsed: cred.totpLastStepUsed,
    });
    if (!verified.ok) {
      return { ok: false, status: 401, message: verified.reason };
    }
    await prisma.adminCredential.update({
      where: { userId: params.userId },
      data: { totpLastStepUsed: verified.step },
    });
    return { ok: true };
  }

  if (params.method === "recovery") {
    const records = Array.isArray(cred.recoveryCodesHash)
      ? (cred.recoveryCodesHash as RecoveryCodeRecord[])
      : [];
    const consumed = consumeRecoveryCode(records, params.code || "");
    if (!consumed.ok) {
      return { ok: false, status: 401, message: "Invalid or already-used recovery code" };
    }
    await prisma.adminCredential.update({
      where: { userId: params.userId },
      data: { recoveryCodesHash: consumed.updatedRecords as any },
    });
    return { ok: true };
  }

  if (params.method === "webauthn") {
    if (
      !cred.webauthnChallenge ||
      !cred.webauthnChallengeExpiresAt ||
      cred.webauthnChallengeExpiresAt.getTime() <= Date.now()
    ) {
      return { ok: false, status: 400, message: "Passkey challenge expired. Request a new challenge." };
    }
    const credentialId = String(params.credential?.id || "").trim();
    if (!credentialId) {
      return { ok: false, status: 400, message: "Missing passkey credential response" };
    }
    const passkey = await prisma.adminPasskey.findUnique({
      where: { credentialId },
    });
    if (!passkey || passkey.userId !== params.userId) {
      return { ok: false, status: 401, message: "Passkey not recognized for this admin account" };
    }

    try {
      const config = getWebAuthnConfig(params.headers);
      const result = verifyAuthenticationResponse({
        credential: params.credential,
        passkey: {
          id: passkey.id,
          credentialId: passkey.credentialId,
          publicKey: passkey.publicKey,
          algorithm: passkey.algorithm,
          counter: passkey.counter,
          transports: passkey.transports,
        },
        expectedChallenge: cred.webauthnChallenge,
        config,
      });

      await prisma.$transaction([
        prisma.adminPasskey.update({
          where: { id: passkey.id },
          data: { counter: result.newCounter, lastUsedAt: new Date() },
        }),
        prisma.adminCredential.update({
          where: { userId: params.userId },
          data: { webauthnChallenge: null, webauthnChallengeExpiresAt: null },
        }),
      ]);
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        status: 401,
        message: error instanceof Error ? error.message : "Passkey verification failed",
      };
    }
  }

  return { ok: false, status: 400, message: "Unsupported MFA verification method" };
}

