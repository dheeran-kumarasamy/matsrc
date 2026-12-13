import { prisma } from "@matsrc/db";
import { getTrustedClientIp } from "@matsrc/db/lib/client-ip";
import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedAdminForMfa } from "@/lib/mfa-session-update";
import { hashPassword, verifyPassword } from "@/lib/password";
import { checkBreachedPassword, validateStrongPassword } from "@/lib/password-policy";
import { emitAdminSecurityAlert } from "@/lib/security-alerts";

export async function POST(request: NextRequest) {
  const authResult = await requireAuthenticatedAdminForMfa();
  if (!authResult.ok) {
    return NextResponse.json(authResult.body, { status: authResult.status });
  }

  const body = (await request.json().catch(() => ({}))) as {
    currentPassword?: string;
    newPassword?: string;
  };

  const currentPassword = String(body.currentPassword || "");
  const newPassword = String(body.newPassword || "");

  if (!currentPassword || !newPassword) {
    return NextResponse.json({ message: "Current password and new password are required" }, { status: 400 });
  }

  const user = await prisma.user.findUnique({
    where: { id: authResult.admin.userId },
    include: { adminCredential: true },
  });
  if (!user?.adminCredential) {
    return NextResponse.json({ message: "Admin credential record not found" }, { status: 400 });
  }

  const currentValid = await verifyPassword(currentPassword, user.adminCredential.passwordHash);
  if (!currentValid) {
    return NextResponse.json({ message: "Current password is incorrect" }, { status: 401 });
  }

  const policy = validateStrongPassword(newPassword, { email: user.email, name: user.name });
  if (!policy.valid) {
    return NextResponse.json({ message: policy.reason || "Invalid new password" }, { status: 400 });
  }

  const breached = await checkBreachedPassword(newPassword);
  if (!breached.safe) {
    return NextResponse.json(
      { message: breached.reason || "Password appears in known data breaches" },
      { status: 400 }
    );
  }

  const newHash = await hashPassword(newPassword);
  const now = new Date();

  await prisma.adminCredential.update({
    where: { userId: user.id },
    data: {
      passwordHash: newHash,
      passwordRotatedAt: now,
      mustRotatePassword: false,
    },
  });

  if (authResult.admin.sessionId) {
    await prisma.adminSession
      .updateMany({
        where: {
          userId: user.id,
          id: { not: authResult.admin.sessionId },
          revokedAt: null,
        },
        data: { revokedAt: now, revokeReason: "PASSWORD_ROTATED" },
      })
      .catch(() => {});
  }

  await emitAdminSecurityAlert({
    eventType: "ADMIN_PASSWORD_ROTATED",
    severity: "P1",
    email: user.email,
    ip: getTrustedClientIp(request.headers),
  });

  return NextResponse.json({ ok: true });
}

