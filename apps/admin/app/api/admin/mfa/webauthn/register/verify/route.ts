import { prisma } from "@matsrc/db";
import { NextRequest, NextResponse } from "next/server";
import { generateRecoveryCodes, type RecoveryCodeRecord } from "@/lib/mfa-crypto";
import {
  requireAuthenticatedAdminForMfa,
  stampAdminSessionMfa,
} from "@/lib/mfa-session-update";
import { getWebAuthnConfig, verifyRegistrationResponse } from "@/lib/webauthn";

export async function POST(request: NextRequest) {
  const authResult = await requireAuthenticatedAdminForMfa();
  if (!authResult.ok) {
    return NextResponse.json(authResult.body, { status: authResult.status });
  }

  const body = (await request.json().catch(() => ({}))) as {
    credential?: any;
    label?: string;
  };
  if (!body.credential?.id || !body.credential?.response?.clientDataJSON || !body.credential?.response?.attestationObject) {
    return NextResponse.json({ message: "Invalid passkey registration payload" }, { status: 400 });
  }

  const cred = await prisma.adminCredential.findUnique({
    where: { userId: authResult.admin.userId },
  });
  if (
    !cred?.webauthnChallenge ||
    !cred.webauthnChallengeExpiresAt ||
    cred.webauthnChallengeExpiresAt.getTime() <= Date.now()
  ) {
    return NextResponse.json({ message: "Registration challenge expired" }, { status: 400 });
  }

  let verified;
  try {
    const config = getWebAuthnConfig(request.headers);
    verified = verifyRegistrationResponse({
      credential: body.credential,
      expectedChallenge: cred.webauthnChallenge,
      config,
    });
  } catch (error) {
    return NextResponse.json(
      { message: error instanceof Error ? error.message : "Failed to verify passkey" },
      { status: 400 }
    );
  }

  const now = Date.now();
  const nowDate = new Date(now);
  const existingRecovery = Array.isArray(cred.recoveryCodesHash)
    ? (cred.recoveryCodesHash as RecoveryCodeRecord[])
    : [];
  let plainRecoveryCodes: string[] | undefined;
  let recoveryPayload = existingRecovery;

  if (existingRecovery.length === 0) {
    const minted = generateRecoveryCodes(10);
    plainRecoveryCodes = minted.plainCodes;
    recoveryPayload = minted.hashedRecords;
  }

  const label = (body.label || "Security Key / Passkey").trim().slice(0, 64);

  await prisma.$transaction([
    prisma.adminPasskey.create({
      data: {
        userId: authResult.admin.userId,
        credentialId: verified.credentialId,
        publicKey: verified.publicKey,
        algorithm: verified.algorithm,
        counter: verified.counter,
        transports: verified.transports,
        label,
      },
    }),
    prisma.adminCredential.update({
      where: { userId: authResult.admin.userId },
      data: {
        webauthnChallenge: null,
        webauthnChallengeExpiresAt: null,
        mfaEnrolledAt: cred.mfaEnrolledAt ?? nowDate,
        recoveryCodesHash: recoveryPayload as any,
      },
    }),
  ]);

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

