import { NextRequest, NextResponse } from "next/server";
import { forwardMfaApiCall, requireAuthenticatedAdminForMfa } from "@/lib/mfa-session-update";

export async function POST(request: NextRequest) {
  const authResult = await requireAuthenticatedAdminForMfa();
  if (!authResult.ok) {
    return NextResponse.json(authResult.body, { status: authResult.status });
  }

  const body = (await request.json().catch(() => ({}))) as { credential?: any; label?: string };
  if (!body.credential?.id || !body.credential?.response?.clientDataJSON || !body.credential?.response?.attestationObject) {
    return NextResponse.json({ message: "Invalid passkey registration payload" }, { status: 400 });
  }

  const res = await forwardMfaApiCall(
    authResult.admin,
    "/admin/internal-auth/mfa/webauthn/register/verify",
    "POST",
    {
      userId: authResult.admin.userId,
      sessionId: authResult.admin.sessionId,
      credential: body.credential,
      label: body.label,
    },
    request.headers
  );
  if (!res.ok) {
    return NextResponse.json({ message: res.message }, { status: res.status });
  }
  return NextResponse.json(res.data);
}
