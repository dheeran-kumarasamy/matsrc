import { prisma } from "@matsrc/db";
import { NextRequest, NextResponse } from "next/server";
import {
  decryptMfaSecret,
  generateRecoveryCodes,
  verifyTotpCode,
  type RecoveryCodeRecord,
} from "@/lib/mfa-crypto";
import {
  checkMfaAttemptRateLimit,
  requireAuthenticatedAdminForMfa,
  stampAdminSessionMfa,
} from "@/lib/mfa-session-update";

export async function POST(request: NextRequest) {
  const authResult = await requireAuthenticatedAdminForMfa();
  if (!authResult.ok) {
    return NextResponse.json(authResult.body, { status: authResult.status });
  }

  const rl = await checkMfaAttemptRateLimit(authResult.admin.userId);
  if (rl.unavailable) {
    return NextResponse.json({ message: "Rate limit store unavailable" }, { status: 503 });
  }
  if (!rl.allowed) {
    return NextResponse.json({ message: "Too many MFA attempts. Wait 5 minutes." }, { status: 429 });
  }

  const body = (await request.json().catch(() => ({}))) as {
    code?: string;
    mode?: "enroll" | "verify";
  };
  const code = String(body.code || "").trim();
  const isEnrollMode = body.mode === "enroll";

  const cred = await prisma.adminCredential.findUnique({
    where: { userId: authResult.admin.userId },
  });
  if (!cred) {
    return NextResponse.json({ message: "Credential record not found" }, { status: 400 });
  }

  const encryptedSecret = isEnrollMode
    ? cred.totpPendingSecretEncrypted
    : cred.totpSecretEncrypted || cred.totpPendingSecretEncrypted;
  if (!encryptedSecret) {
    return NextResponse.json({ message: "TOTP setup has not been started" }, { status: 400 });
  }

  const secret = decryptMfaSecret(encryptedSecret);
  const verified = verifyTotpCode({
    secret,
    code,
    lastStepUsed: isEnrollMode ? null : cred.totpLastStepUsed,
  });

  if (!verified.ok) {
    return NextResponse.json({ message: verified.reason }, { status: 401 });
  }

  const now = Date.now();
  const nowDate = new Date(now);
  let plainRecoveryCodes: string[] | undefined;

  if (isEnrollMode || !cred.totpEnabledAt) {
    const existingRecovery = Array.isArray(cred.recoveryCodesHash)
      ? (cred.recoveryCodesHash as RecoveryCodeRecord[])
      : [];
    let recoveryPayload = existingRecovery;
    if (existingRecovery.length === 0) {
      const minted = generateRecoveryCodes(10);
      plainRecoveryCodes = minted.plainCodes;
      recoveryPayload = minted.hashedRecords;
    }

    await prisma.adminCredential.update({
      where: { userId: authResult.admin.userId },
      data: {
        totpSecretEncrypted: encryptedSecret,
        totpPendingSecretEncrypted: null,
        totpEnabledAt: cred.totpEnabledAt ?? nowDate,
        totpLastStepUsed: verified.step,
        mfaEnrolledAt: cred.mfaEnrolledAt ?? nowDate,
        recoveryCodesHash: recoveryPayload as any,
      },
    });
  } else {
    await prisma.adminCredential.update({
      where: { userId: authResult.admin.userId },
      data: { totpLastStepUsed: verified.step },
    });
  }

  const stamped = await stampAdminSessionMfa({
    sessionId: authResult.admin.sessionId,
    markMfaVerified: true,
    markStepUpVerified: true,
    now,
  });

  return NextResponse.json({
    ok: true,
    mfaVerifiedAt: stamped.mfaVerifiedAt,
    stepUpVerifiedAt: stamped.stepUpVerifiedAt,
    ...(plainRecoveryCodes ? { recoveryCodes: plainRecoveryCodes } : {}),
  });
}

