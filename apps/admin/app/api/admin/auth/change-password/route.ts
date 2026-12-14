import { getTrustedClientIp } from "@matsrc/db/lib/client-ip";
import { NextRequest, NextResponse } from "next/server";
import { forwardMfaApiCall, requireAuthenticatedAdminForMfa } from "@/lib/mfa-session-update";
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

  const res = await forwardMfaApiCall(
    authResult.admin,
    "/admin/internal-auth/change-password",
    "POST",
    {
      userId: authResult.admin.userId,
      currentPassword,
      newPassword,
      sessionId: authResult.admin.sessionId,
    }
  );
  if (!res.ok) {
    return NextResponse.json({ message: res.message }, { status: res.status });
  }

  await emitAdminSecurityAlert({
    eventType: "ADMIN_PASSWORD_ROTATED",
    severity: "P1",
    email: authResult.admin.email,
    ip: getTrustedClientIp(request.headers),
  });

  return NextResponse.json({ ok: true });
}
