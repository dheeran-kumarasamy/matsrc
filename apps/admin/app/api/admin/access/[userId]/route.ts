import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { callAdminInternalApi, isValidAdminId } from "@/lib/internal-api";
import { verifyNextStepUpAccess } from "@/lib/step-up";

export async function PATCH(
  request: NextRequest,
  { params }: { params: { userId: string } }
) {
  const session = await auth();
  const stepUp = await verifyNextStepUpAccess(session?.user as any, { requireSuperAdmin: true });
  if (!stepUp.ok) {
    return NextResponse.json(
      { message: stepUp.body.message, code: stepUp.body.code },
      { status: stepUp.status }
    );
  }

  if (!isValidAdminId(params.userId)) {
    return NextResponse.json({ message: "Invalid admin user ID" }, { status: 400 });
  }

  const body = (await request.json().catch(() => ({}))) as { menus?: string[]; adminRoles?: string[] };
  const res = await callAdminInternalApi(`/admin/internal-auth/access/${params.userId}`, {
    method: "PATCH",
    body: {
      menus: Array.isArray(body.menus) ? body.menus : [],
      adminRoles: Array.isArray(body.adminRoles) ? body.adminRoles : undefined,
    },
    actor: stepUp.user,
  });

  if (!res.ok) {
    return NextResponse.json({ message: res.message, code: res.code }, { status: res.status });
  }
  return NextResponse.json(res.data);
}
