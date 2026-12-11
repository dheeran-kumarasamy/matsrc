import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { getBackendApiUrl } from "@/lib/admin-proxy";
import { getAdminServiceHeaders, type ServiceUserIdentity } from "@/lib/service-auth";


// Proxies the NestJS admin/supplier-invoices/:id/file endpoint — same
// pattern as apps/admin/app/api/admin/advance-payments/[id]/screenshot/route.ts.
// An <a>/<iframe> cannot attach the custom X-User-* headers the rest of
// this app's adminApi* helpers rely on, so this route re-authenticates via
// the NextAuth session and forwards to the NestJS endpoint, which
// re-checks the ADMIN role itself via RoleGuard — gated at both layers.
export async function GET(request: Request, { params }: { params: { id: string } }) {
  const session = await auth();
  const user = session?.user as { id?: string; email?: string | null; name?: string | null; role?: string } | undefined;

  if (!user?.email || (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const response = await fetch(`${getBackendApiUrl()}/admin/supplier-invoices/${params.id}/file`, {
    cache: "no-store",
    headers: getAdminServiceHeaders(user),
  });

  if (!response.ok) {
    return NextResponse.json({ error: "Failed to load invoice file" }, { status: response.status });
  }

  const contentType = response.headers.get("Content-Type") || "application/octet-stream";
  const contentDisposition = response.headers.get("Content-Disposition") || undefined;
  const body = await response.arrayBuffer();

  return new NextResponse(body, {
    headers: {
      "Content-Type": contentType,
      ...(contentDisposition ? { "Content-Disposition": contentDisposition } : {}),
      "Cache-Control": "private, no-store",
    },
  });
}
