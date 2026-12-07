import { NextResponse } from "next/server";
import { auth } from "@/auth";

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000/api";

/**
 * Shared ADMIN/SUPER_ADMIN session-authenticated proxy for NestJS bulk invoice
 * export preview (JSON) and `.zip` download endpoints.
 */
export async function proxyAdminBulkExport(
  request: Request,
  nestBasePath: string,
  fallbackZipName: string
): Promise<NextResponse> {
  const session = await auth();
  const user = session?.user as { id?: string; email?: string | null; name?: string | null; role?: string } | undefined;

  if (!user?.email || (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const url = new URL(request.url);
  const isPreview = url.searchParams.get("preview") === "1";

  const upstreamParams = new URLSearchParams(url.searchParams);
  upstreamParams.delete("preview");
  const queryString = upstreamParams.toString();
  const suffix = isPreview ? "/preview" : "";
  const upstreamUrl = `${API_BASE_URL}${nestBasePath}${suffix}${queryString ? `?${queryString}` : ""}`;

  const response = await fetch(upstreamUrl, {
    cache: "no-store",
    headers: {
      "X-User-Id": user.id || user.email,
      "X-User-Email": user.email,
      "X-User-Name": user.name || "Admin",
      "X-User-Role": user.role || "ADMIN",
    },
  });

  if (!response.ok) {
    const errorPayload = await response.json().catch(() => ({ error: "Failed to export invoices" }));
    return NextResponse.json(
      { error: errorPayload?.message || errorPayload?.error || "Failed to export invoices" },
      { status: response.status }
    );
  }

  if (isPreview) {
    const data = await response.json().catch(() => ({}));
    return NextResponse.json(data);
  }

  const body = await response.arrayBuffer();
  const disposition = response.headers.get("content-disposition") || `attachment; filename="${fallbackZipName}"`;

  return new NextResponse(body, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": disposition,
      "Cache-Control": "private, no-store",
    },
  });
}
