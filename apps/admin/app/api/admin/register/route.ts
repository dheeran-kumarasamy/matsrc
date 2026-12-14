import { NextResponse } from "next/server";

export async function POST() {
  return NextResponse.json(
    {
      message: "Direct admin registration is disabled. Use invite-only onboarding via /api/admin/invites.",
      code: "INVITE_REQUIRED",
    },
    { status: 410 }
  );
}
