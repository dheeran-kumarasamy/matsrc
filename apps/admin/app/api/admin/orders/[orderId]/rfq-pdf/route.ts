import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { getBackendApiUrl } from "@/lib/admin-proxy";
import { getAdminServiceHeaders, type ServiceUserIdentity } from "@/lib/service-auth";


// Proxies the NestJS admin/orders/:orderId/rfq/pdf endpoint so a plain
// <a href> download link can load the PDF with the admin's session (browser
// navigations cannot attach the custom X-User-* headers the rest of this
// app's adminApi* helpers rely on). Still fully authorization-gated: this
// route re-validates the caller is a signed-in ADMIN/SUPER_ADMIN before
// forwarding anything, and the downstream NestJS route re-checks the ADMIN
// role itself via RoleGuard — mirrors the existing invoice PDF proxy
// (apps/admin/app/api/admin/orders/[orderId]/invoice/pdf/route.ts).
export async function GET(request: Request, { params }: { params: { orderId: string } }) {
  const session = await auth();
  const user = session?.user as { id?: string; email?: string | null; name?: string | null; role?: string } | undefined;

  if (!user?.email || (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const response = await fetch(`${getBackendApiUrl()}/admin/orders/${params.orderId}/rfq/pdf`, {
    cache: "no-store",
    headers: getAdminServiceHeaders(user),
  });

  if (!response.ok) {
    return NextResponse.json({ error: "Failed to load RFQ PDF" }, { status: response.status });
  }

  const body = await response.arrayBuffer();
  const contentDisposition = response.headers.get("content-disposition");

  return new NextResponse(body, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": contentDisposition || "attachment",
      "Cache-Control": "private, no-store",
    },
  });
}
