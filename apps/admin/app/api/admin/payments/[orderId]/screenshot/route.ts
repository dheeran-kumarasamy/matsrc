import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { getBackendApiUrl } from "@/lib/admin-proxy";
import { getAdminServiceHeaders, type ServiceUserIdentity } from "@/lib/service-auth";


// Proxies the NestJS admin/payments/:orderId/screenshot endpoint so an <img>
// tag in the admin UI can load the screenshot with the admin's session
// (browser <img src> requests cannot attach the custom X-User-* headers the
// rest of this app's adminApi* helpers rely on). Still fully
// authorization-gated: this route re-validates the caller is a signed-in
// ADMIN/SUPER_ADMIN before forwarding anything, and the downstream NestJS
// route re-checks the ADMIN role itself via RoleGuard — a non-admin caller
// is rejected at both layers, never relying on a hidden frontend control.
export async function GET(request: Request, { params }: { params: { orderId: string } }) {
  const session = await auth();
  const user = session?.user as { id?: string; email?: string | null; name?: string | null; role?: string } | undefined;

  if (!user?.email || (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const response = await fetch(`${getBackendApiUrl()}/admin/payments/${params.orderId}/screenshot`, {
    cache: "no-store",
    headers: getAdminServiceHeaders(user),
  });

  if (!response.ok) {
    return NextResponse.json({ error: "Failed to load screenshot" }, { status: response.status });
  }

  const contentType = response.headers.get("Content-Type") || "application/octet-stream";
  const body = await response.arrayBuffer();

  return new NextResponse(body, {
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "private, no-store",
    },
  });
}
