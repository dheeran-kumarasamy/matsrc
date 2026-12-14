import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { callAdminInternalApi, isValidAdminId } from "@/lib/internal-api";
import { verifyNextStepUpAccess } from "@/lib/step-up";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: { orderId: string } }) {
  const session = await auth();
  const stepUp = await verifyNextStepUpAccess(session?.user as any);
  if (!stepUp.ok) {
    return NextResponse.json(stepUp.body, { status: stepUp.status });
  }

  if (!isValidAdminId(params.orderId)) {
    return NextResponse.json({ error: "Invalid order ID" }, { status: 400 });
  }

  const body = await request.json().catch(() => ({}));
  const res = await callAdminInternalApi(`/admin/orders/${params.orderId}/cancel`, {
    method: "POST",
    body,
    actor: stepUp.user,
  });
  if (!res.ok) {
    return NextResponse.json({ error: res.message, code: res.code }, { status: res.status });
  }
  return NextResponse.json(res.data);
}
