import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { getBackendApiUrl } from "@/lib/admin-proxy";
import { getAdminServiceHeaders, type ServiceUserIdentity } from "@/lib/service-auth";


// Proxies the NestJS admin/ratings/:orderId endpoint (rating + receipt
// metadata) with the admin's NextAuth session re-validated server-side —
// mirrors the existing admin/payments and admin/orders/invoice proxy
// pattern. The downstream NestJS route re-checks the ADMIN role itself via
// RoleGuard, so a non-admin caller is rejected at both layers, never
// relying on a hidden frontend control.
export async function GET(request: Request, { params }: { params: { orderId: string } }) {
  const session = await auth();
  const user = session?.user as { id?: string; email?: string | null; name?: string | null; role?: string } | undefined;

  if (!user?.email || (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const response = await fetch(`${getBackendApiUrl()}/admin/ratings/${params.orderId}`, {
    cache: "no-store",
    headers: getAdminServiceHeaders(user),
  });

  const data = await response.json().catch(() => ({}));
  return NextResponse.json(data, { status: response.status });
}
