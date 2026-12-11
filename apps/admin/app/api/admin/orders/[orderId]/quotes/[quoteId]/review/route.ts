import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { getBackendApiUrl } from "@/lib/admin-proxy";
import { getAdminServiceHeaders, type ServiceUserIdentity } from "@/lib/service-auth";


function adminHeaders(user: ServiceUserIdentity) {
  return getAdminServiceHeaders(user);
}

export async function POST(
  request: Request,
  { params }: { params: { orderId: string; quoteId: string } }
) {
  const session = await auth();
  const user = session?.user as { id?: string; email?: string | null; name?: string | null; role?: string } | undefined;

  if (!user?.email || (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await request.json().catch(() => ({}));

  const response = await fetch(`${getBackendApiUrl()}/admin/orders/${params.orderId}/quotes/${params.quoteId}/review`, {
    method: "POST",
    headers: {
      ...adminHeaders(user as any),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  const data = await response.json().catch(() => ({}));
  return NextResponse.json(data, { status: response.status });
}
