import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { callAdminInternalApi } from "@/lib/internal-api";
import { getAdminMfaEnforcementMode, isStepUpFresh, isStepUpRequiredInNext } from "@/lib/mfa-constants";

export async function GET() {
  const session = await auth();
  const user = session?.user as
    | {
        id?: string;
        email?: string | null;
        name?: string | null;
        role?: string;
        adminRoles?: string[];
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

  const res = await callAdminInternalApi(`/admin/internal-auth/mfa/status?userId=${encodeURIComponent(user.id)}`, {
    method: "GET",
    actor: user,
  });
  if (!res.ok) {
    return NextResponse.json({ message: res.message }, { status: res.status });
  }

  return NextResponse.json({
    enforcement: getAdminMfaEnforcementMode(),
    stepUpEnforced: isStepUpRequiredInNext(),
    stepUpFresh: isStepUpFresh(user.stepUpVerifiedAt),
    ...res.data,
    mfaVerifiedAt: user.mfaVerifiedAt ?? null,
    stepUpVerifiedAt: user.stepUpVerifiedAt ?? null,
  });
}
