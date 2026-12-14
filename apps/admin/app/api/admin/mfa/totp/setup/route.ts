import { NextResponse } from "next/server";
import { forwardMfaApiCall, requireAuthenticatedAdminForMfa } from "@/lib/mfa-session-update";

export async function POST() {
  const authResult = await requireAuthenticatedAdminForMfa();
  if (!authResult.ok) {
    return NextResponse.json(authResult.body, { status: authResult.status });
  }

  const res = await forwardMfaApiCall(authResult.admin, "/admin/internal-auth/mfa/totp/setup", "POST", {
    userId: authResult.admin.userId,
    email: authResult.admin.email,
  });
  if (!res.ok) {
    return NextResponse.json({ message: res.message }, { status: res.status });
  }
  return NextResponse.json(res.data);
}
