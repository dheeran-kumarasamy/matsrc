import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { callAdminInternalApi, isValidAdminId } from "@/lib/internal-api";

export const dynamic = "force-dynamic";

export async function POST(_request: Request, { params }: { params: { orderId: string } }) {
  const session = await auth();
  const user = session?.user as
    | { id?: string; email?: string | null; name?: string | null; role?: string; adminRoles?: string[] }
    | undefined;
  if (!user?.email || (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  if (!isValidAdminId(params.orderId)) {
    return NextResponse.json({ error: "Invalid order ID" }, { status: 400 });
  }

  const res = await callAdminInternalApi(`/admin/orders/${params.orderId}/confirm-delivery`, {
    method: "POST",
    actor: user,
  });
  if (!res.ok) {
    return NextResponse.json({ error: res.message, code: res.code }, { status: res.status });
  }
  return NextResponse.json(res.data);
}
