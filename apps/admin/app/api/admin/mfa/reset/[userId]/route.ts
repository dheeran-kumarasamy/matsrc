import { prisma } from "@matsrc/db";
import { getTrustedClientIp } from "@matsrc/db/lib/client-ip";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { revokeAllAdminSessions } from "@/lib/admin-session";
import { emitAdminSecurityAlert } from "@/lib/security-alerts";
import { verifyNextStepUpAccess } from "@/lib/step-up";

export async function POST(
  request: NextRequest,
  { params }: { params: { userId: string } }
) {
  const session = await auth();
  const stepUp = await verifyNextStepUpAccess(session?.user as any, {
    requireSuperAdmin: true,
    prisma: prisma as any,
  });
  if (!stepUp.ok) {
    return NextResponse.json(stepUp.body, { status: stepUp.status });
  }

  const targetId = (params.userId || "").trim();
  if (!targetId || !/^[a-zA-Z0-9_-]{4,64}$/.test(targetId)) {
    return NextResponse.json({ message: "Invalid admin user ID" }, { status: 400 });
  }

  const target = await prisma.user.findUnique({
    where: { id: targetId },
    select: { id: true, email: true, role: true },
  });
  if (!target || (target.role !== "ADMIN" && target.role !== "SUPER_ADMIN")) {
    return NextResponse.json({ message: "Admin user not found" }, { status: 404 });
  }

  await prisma.$transaction([
    prisma.adminPasskey.deleteMany({ where: { userId: target.id } }),
    prisma.adminCredential.updateMany({
      where: { userId: target.id },
      data: {
        totpSecretEncrypted: null,
        totpPendingSecretEncrypted: null,
        totpEnabledAt: null,
        totpLastStepUsed: null,
        recoveryCodesHash: undefined,
        mfaEnrolledAt: null,
        webauthnChallenge: null,
        webauthnChallengeExpiresAt: null,
      },
    }),
  ]);

  await revokeAllAdminSessions(prisma as any, target.id, "MFA_RESET_BY_SUPER_ADMIN");

  await emitAdminSecurityAlert({
    eventType: "ADMIN_MFA_RESET",
    severity: "P1",
    email: stepUp.user.email,
    ip: getTrustedClientIp(request.headers),
    details: { targetUserId: target.id },
  });

  return NextResponse.json({ ok: true });
}

