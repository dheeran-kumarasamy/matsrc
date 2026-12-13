import { prisma } from "@matsrc/db";
import { NextRequest, NextResponse } from "next/server";
import { ADMIN_WEBAUTHN_CHALLENGE_TTL_MS } from "@/lib/mfa-constants";
import { requireAuthenticatedAdminForMfa } from "@/lib/mfa-session-update";
import {
  buildRegistrationOptions,
  generateWebAuthnChallenge,
  getWebAuthnConfig,
} from "@/lib/webauthn";

export async function POST(request: NextRequest) {
  const authResult = await requireAuthenticatedAdminForMfa();
  if (!authResult.ok) {
    return NextResponse.json(authResult.body, { status: authResult.status });
  }

  const user = await prisma.user.findUnique({
    where: { id: authResult.admin.userId },
    select: {
      id: true,
      email: true,
      name: true,
      adminPasskeys: { select: { credentialId: true } },
    },
  });
  if (!user?.email) {
    return NextResponse.json({ message: "Admin user not found" }, { status: 404 });
  }

  const challenge = generateWebAuthnChallenge();
  await prisma.adminCredential.update({
    where: { userId: user.id },
    data: {
      webauthnChallenge: challenge,
      webauthnChallengeExpiresAt: new Date(Date.now() + ADMIN_WEBAUTHN_CHALLENGE_TTL_MS),
    },
  });

  const config = getWebAuthnConfig(request.headers);
  const options = buildRegistrationOptions({
    userId: user.id,
    userEmail: user.email,
    userName: user.name,
    challenge,
    config,
    excludeCredentialIds: user.adminPasskeys.map((pk) => pk.credentialId),
  });

  return NextResponse.json({ options });
}

