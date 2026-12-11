import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { getBackendApiUrl } from "@/lib/admin-proxy";
import { getAdminServiceHeaders, type ServiceUserIdentity } from "@/lib/service-auth";


// GET /api/admin/orders/[orderId]/site-receipt-sheet/pdf
// Legacy alias route: proxies the NestJS admin/orders/:orderId/invoice/delivery-challan/pdf endpoint
// so an admin can download the Delivery Challan PDF.
export async function GET(request: Request, { params }: { params: { orderId: string } }) {
  const session = await auth();
  const user = session?.user as { id?: string; email?: string | null; name?: string | null; role?: string } | undefined;

  if (!user?.email || (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const response = await fetch(`${getBackendApiUrl()}/admin/orders/${params.orderId}/invoice/delivery-challan/pdf`, {
    cache: "no-store",
    headers: getAdminServiceHeaders(user),
  });

  if (!response.ok) {
    return NextResponse.json({ error: "Failed to load Delivery Challan PDF" }, { status: response.status });
  }

  const body = await response.arrayBuffer();
  const contentDisposition = response.headers.get("Content-Disposition") || "inline";

  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": contentDisposition,
      "Cache-Control": "private, no-store",
    },
  });
}
