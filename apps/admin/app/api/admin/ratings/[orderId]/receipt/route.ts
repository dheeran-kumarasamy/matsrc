import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { getBackendApiUrl } from "@/lib/admin-proxy";
import { getAdminServiceHeaders, type ServiceUserIdentity } from "@/lib/service-auth";


// Proxies the NestJS admin/ratings/:orderId/receipt endpoint so a plain
// <a href>/<img> download link can load the receipt with the admin's
// session (browser navigations cannot attach the custom X-User-* headers
// the rest of this app's adminApi* helpers rely on). Still fully
// authorization-gated: this route re-validates the caller is a signed-in
// ADMIN/SUPER_ADMIN before forwarding anything, and the downstream NestJS
// route re-checks the ADMIN role itself via RoleGuard — mirrors the
// existing payments screenshot proxy
// (apps/admin/app/api/admin/payments/[orderId]/screenshot/route.ts).
export async function GET(request: Request, { params }: { params: { orderId: string } }) {
  const session = await auth();
  const user = session?.user as { id?: string; email?: string | null; name?: string | null; role?: string } | undefined;

  if (!user?.email || (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const response = await fetch(`${getBackendApiUrl()}/admin/ratings/${params.orderId}/receipt`, {
    cache: "no-store",
    headers: getAdminServiceHeaders(user),
  });

  if (!response.ok) {
    return NextResponse.json({ error: "Failed to load receipt" }, { status: response.status });
  }

  const contentType = response.headers.get("Content-Type") || "application/octet-stream";
  const contentDisposition = response.headers.get("Content-Disposition") || "inline";
  const body = await response.arrayBuffer();

  return new NextResponse(body, {
    headers: {
      "Content-Type": contentType,
      "Content-Disposition": contentDisposition,
      "Cache-Control": "private, no-store",
    },
  });
}
