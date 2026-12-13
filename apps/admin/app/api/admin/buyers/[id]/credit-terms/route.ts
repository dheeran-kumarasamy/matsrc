import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { getBackendApiUrl } from "@/lib/admin-proxy";
import { getAdminServerHeaders } from "@/lib/service-auth";

async function requireAdmin() {
  const session = await auth();
  const user = session?.user as { id?: string; email?: string | null; name?: string | null; role?: string } | undefined;
  if (!user?.email || (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN")) {
    return null;
  }
  return user;
}

export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  const user = await requireAdmin();
  if (!user?.email) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await request.json().catch(() => ({}));

  const response = await fetch(`${getBackendApiUrl()}/admin/buyers/${params.id}/credit-terms`, {
    method: "PATCH",
    headers: {
      ...getAdminServerHeaders(user),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  const data = await response.json().catch(() => ({}));
  return NextResponse.json(data, { status: response.status });
}

