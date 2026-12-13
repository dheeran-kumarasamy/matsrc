import { prisma } from "@matsrc/db";
import { NextResponse } from "next/server";
import { buildTotpOtpAuthUri, encryptMfaSecret, generateTotpSecret } from "@/lib/mfa-crypto";
import { requireAuthenticatedAdminForMfa } from "@/lib/mfa-session-update";

export async function POST() {
  const authResult = await requireAuthenticatedAdminForMfa();
  if (!authResult.ok) {
    return NextResponse.json(authResult.body, { status: authResult.status });
  }

  const secret = generateTotpSecret();
  const encryptedPending = encryptMfaSecret(secret);

  await prisma.adminCredential.update({
    where: { userId: authResult.admin.userId },
    data: { totpPendingSecretEncrypted: encryptedPending },
  });

  const otpauthUri = buildTotpOtpAuthUri({
    secret,
    email: authResult.admin.email,
  });

  return NextResponse.json({
    ok: true,
    manualSecret: secret,
    otpauthUri,
  });
}

