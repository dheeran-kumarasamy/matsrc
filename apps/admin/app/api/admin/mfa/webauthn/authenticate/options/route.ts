import { prisma } from "@matsrc/db";
import { NextRequest, NextResponse } from "next/server";
import { ADMIN_WEBAUTHN_CHALLENGE_TTL_MS } from "@/lib/mfa-constants";
import { requireAuthenticatedAdminForMfa } from "@/lib/mfa-session-update";
import {
  buildAuthenticationOptions,
  generateWebAuthnChallenge,
  getWebAuthnConfig,
} from "@/lib/webauthn";

export async function POST(request: NextRequest) {
  const authResult = await requireAuthenticatedAdminForMfa();
  if (!authResult.ok) {
    return NextResponse.json(authResult.body, { status: authResult.status });
  }

  const passkeys = await prisma.adminPasskey.findMany({
    where: { userId: authResult.admin.userId },
    select: { credentialId: true, transports: true },
  });
  if (passkeys.length === 0) {
    return NextResponse.json({ message: "No passkeys registered for this account" }, { status: 400 });
  }

  const challenge = generateWebAuthnChallenge();
  await prisma.adminCredential.update({
    where: { userId: authResult.admin.userId },
    data: {
      webauthnChallenge: challenge,
      webauthnChallengeExpiresAt: new Date(Date.now() + ADMIN_WEBAUTHN_CHALLENGE_TTL_MS),
    },
  });

  const config = getWebAuthnConfig(request.headers);
  const options = buildAuthenticationOptions({
    challenge,
    config,
    allowCredentials: passkeys,
  });

  return NextResponse.json({ options });
}

