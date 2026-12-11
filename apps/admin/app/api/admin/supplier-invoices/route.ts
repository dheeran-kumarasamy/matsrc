import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { getBackendApiUrl } from "@/lib/admin-proxy";
import { getAdminServiceHeaders, type ServiceUserIdentity } from "@/lib/service-auth";


// Proxies the NestJS admin/supplier-invoices endpoints with the admin's
// NextAuth session re-validated server-side — mirrors the existing
// admin/advance-payments proxy pattern exactly. The downstream NestJS
// route re-checks the ADMIN role itself via RoleGuard, so a non-admin
// caller is rejected at both layers.
async function requireAdmin() {
  const session = await auth();
  const user = session?.user as { id?: string; email?: string | null; name?: string | null; role?: string } | undefined;
  if (!user?.email || (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN")) {
    return null;
  }
  return user;
}

function adminHeaders(user: ServiceUserIdentity) {
  return getAdminServiceHeaders(user);
}

export async function GET(request: Request) {
  const user = await requireAdmin();
  if (!user?.email) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const status = new URL(request.url).searchParams.get("status");
  const query = status ? `?status=${status}` : "";

  const response = await fetch(`${getBackendApiUrl()}/admin/supplier-invoices${query}`, {
    cache: "no-store",
    headers: adminHeaders(user as any),
  });

  const data = await response.json().catch(() => ([]));
  return NextResponse.json(data, { status: response.status });
}
