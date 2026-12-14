import { NextRequest, NextResponse } from "next/server";
import { forwardMfaApiCall, requireAuthenticatedAdminForMfa } from "@/lib/mfa-session-update";

export async function POST(request: NextRequest) {
  const authResult = await requireAuthenticatedAdminForMfa();
  if (!authResult.ok) {
    return NextResponse.json(authResult.body, { status: authResult.status });
  }

  const body = (await request.json().catch(() => ({}))) as {
    method?: "totp" | "webauthn" | "recovery";
    code?: string;
    credential?: any;
  };

  if (body.method !== "totp" && body.method !== "webauthn" && body.method !== "recovery") {
    return NextResponse.json({ message: "Specify step-up method (totp, webauthn, or recovery)" }, { status: 400 });
  }

  const res = await forwardMfaApiCall(
    authResult.admin,
    "/admin/internal-auth/mfa/verify-factor",
    "POST",
    {
      userId: authResult.admin.userId,
      sessionId: authResult.admin.sessionId,
      method: body.method,
      code: body.code,
      credential: body.credential,
    },
    request.headers
  );

  if (!res.ok) {
    return NextResponse.json({ message: res.message }, { status: res.status });
  }
  return NextResponse.json(res.data);
}
