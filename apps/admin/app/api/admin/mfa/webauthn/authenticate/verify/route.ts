import { NextRequest, NextResponse } from "next/server";
import {
  requireAuthenticatedAdminForMfa,
  stampAdminSessionMfa,
  verifyExistingAdminFactor,
} from "@/lib/mfa-session-update";

export async function POST(request: NextRequest) {
  const authResult = await requireAuthenticatedAdminForMfa();
  if (!authResult.ok) {
    return NextResponse.json(authResult.body, { status: authResult.status });
  }

  const body = (await request.json().catch(() => ({}))) as { credential?: any };
  const verified = await verifyExistingAdminFactor({
    userId: authResult.admin.userId,
    method: "webauthn",
    credential: body.credential,
    headers: request.headers,
  });

  if (!verified.ok) {
    return NextResponse.json({ message: verified.message }, { status: verified.status });
  }

  const stamped = await stampAdminSessionMfa({
    sessionId: authResult.admin.sessionId,
    markMfaVerified: true,
    markStepUpVerified: true,
  });

  return NextResponse.json({
    ok: true,
    mfaVerifiedAt: stamped.mfaVerifiedAt,
    stepUpVerifiedAt: stamped.stepUpVerifiedAt,
  });
}

