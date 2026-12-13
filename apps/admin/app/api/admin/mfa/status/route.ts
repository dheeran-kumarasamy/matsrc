import { prisma } from "@matsrc/db";
import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { getAdminMfaEnforcementMode, isStepUpFresh, isStepUpRequiredInNext } from "@/lib/mfa-constants";

export async function GET() {
  const session = await auth();
  const user = session?.user as
    | {
        id?: string;
        email?: string | null;
        role?: string;
        mfaVerifiedAt?: number | null;
        stepUpVerifiedAt?: number | null;
      }
    | undefined;

  if (!user?.email || !user?.id) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }
  if (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN") {
    return NextResponse.json({ message: "Forbidden" }, { status: 403 });
  }

  const cred = await prisma.adminCredential.findUnique({
    where: { userId: user.id },
    select: {
      totpEnabledAt: true,
      mfaEnrolledAt: true,
      mustRotatePassword: true,
      recoveryCodesHash: true,
    },
  });
  const passkeys = await prisma.adminPasskey.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: "desc" },
    select: { id: true, label: true, createdAt: true, lastUsedAt: true },
  });

  const recoveryRemaining = Array.isArray(cred?.recoveryCodesHash)
    ? (cred!.recoveryCodesHash as Array<{ usedAt?: string | null }>).filter((r) => !r?.usedAt).length
    : 0;

  const totpEnabled = Boolean(cred?.totpEnabledAt);
  const mfaEnrolled = totpEnabled || passkeys.length > 0 || Boolean(cred?.mfaEnrolledAt);

  return NextResponse.json({
    enforcement: getAdminMfaEnforcementMode(),
    stepUpEnforced: isStepUpRequiredInNext(),
    stepUpFresh: isStepUpFresh(user.stepUpVerifiedAt),
    mfaEnrolled,
    totpEnabled,
    passkeys,
    recoveryRemaining,
    mustRotatePassword: Boolean(cred?.mustRotatePassword),
    mfaVerifiedAt: user.mfaVerifiedAt ?? null,
    stepUpVerifiedAt: user.stepUpVerifiedAt ?? null,
  });
}

