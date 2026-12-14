import { getTrustedClientIp } from "@matsrc/db/lib/client-ip";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { callAdminInternalApi, isValidAdminId } from "@/lib/internal-api";
import { emitAdminSecurityAlert } from "@/lib/security-alerts";
import { verifyNextStepUpAccess } from "@/lib/step-up";

export async function POST(
  request: NextRequest,
  { params }: { params: { userId: string } }
) {
  const session = await auth();
  const stepUp = await verifyNextStepUpAccess(session?.user as any, { requireSuperAdmin: true });
  if (!stepUp.ok) {
    return NextResponse.json(stepUp.body, { status: stepUp.status });
  }

  if (!isValidAdminId(params.userId)) {
    return NextResponse.json({ message: "Invalid admin user ID" }, { status: 400 });
  }

  const res = await callAdminInternalApi(`/admin/internal-auth/mfa/reset/${params.userId}`, {
    method: "POST",
    actor: stepUp.user,
  });
  if (!res.ok) {
    return NextResponse.json({ message: res.message, code: res.code }, { status: res.status });
  }

  await emitAdminSecurityAlert({
    eventType: "ADMIN_MFA_RESET",
    severity: "P1",
    email: stepUp.user.email,
    ip: getTrustedClientIp(request.headers),
    details: { targetUserId: params.userId },
  });

  return NextResponse.json({ ok: true });
}
