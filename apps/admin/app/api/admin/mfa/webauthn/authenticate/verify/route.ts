import { NextRequest, NextResponse } from "next/server";
import { forwardMfaApiCall, requireAuthenticatedAdminForMfa } from "@/lib/mfa-session-update";

export async function POST(request: NextRequest) {
  const authResult = await requireAuthenticatedAdminForMfa();
  if (!authResult.ok) {
    return NextResponse.json(authResult.body, { status: authResult.status });
  }

  const body = (await request.json().catch(() => ({}))) as { credential?: any };
  const res = await forwardMfaApiCall(
    authResult.admin,
    "/admin/internal-auth/mfa/verify-factor",
    "POST",
    {
      userId: authResult.admin.userId,
      sessionId: authResult.admin.sessionId,
      method: "webauthn",
      credential: body.credential,
    },
    request.headers
  );
  if (!res.ok) {
    return NextResponse.json({ message: res.message }, { status: res.status });
  }
  return NextResponse.json(res.data);
}
