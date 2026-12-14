import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { callAdminInternalApi, isValidAdminId } from "@/lib/internal-api";
import { verifyNextStepUpAccess } from "@/lib/step-up";

export async function DELETE(
  _request: Request,
  { params }: { params: { inviteId: string } }
) {
  const session = await auth();
  const stepUp = await verifyNextStepUpAccess(session?.user as any, { requireSuperAdmin: true });
  if (!stepUp.ok) {
    return NextResponse.json(stepUp.body, { status: stepUp.status });
  }

  if (!isValidAdminId(params.inviteId)) {
    return NextResponse.json({ message: "Invalid invite ID" }, { status: 400 });
  }

  const res = await callAdminInternalApi(`/admin/internal-auth/invites/${params.inviteId}`, {
    method: "DELETE",
    actor: stepUp.user,
  });
  if (!res.ok) {
    return NextResponse.json({ message: res.message, code: res.code }, { status: res.status });
  }
  return NextResponse.json(res.data);
}
