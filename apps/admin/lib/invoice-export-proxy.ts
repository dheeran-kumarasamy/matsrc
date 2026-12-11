import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { getBackendApiUrl } from "@/lib/admin-proxy";
import { getAdminServiceHeaders, type ServiceUserIdentity } from "@/lib/service-auth";

export async function proxyAdminReportRequest(
  request: Request,
  options: {
    previewPath: string;
    exportPath: string;
    defaultContentType: string;
    fallbackFilename: string;
    errorLabel: string;
  }
): Promise<NextResponse> {
  const session = await auth();
  const user = session?.user as ServiceUserIdentity | undefined;

  if (!user?.email || (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const url = new URL(request.url);
  const isPreview = url.searchParams.get("preview") === "1";

  const upstreamParams = new URLSearchParams(url.searchParams);
  upstreamParams.delete("preview");
  const queryString = upstreamParams.toString();
  const basePath = isPreview ? options.previewPath : options.exportPath;
  const upstreamUrl = `${getBackendApiUrl()}${basePath}${queryString ? `?${queryString}` : ""}`;

  const response = await fetch(upstreamUrl, {
    cache: "no-store",
    headers: getAdminServiceHeaders(user),
  });

  if (!response.ok) {
    const errorPayload = await response.json().catch(() => ({ error: options.errorLabel }));
    return NextResponse.json(
      { error: errorPayload?.message || errorPayload?.error || options.errorLabel },
      { status: response.status }
    );
  }

  if (isPreview) {
    const data = await response.json().catch(() => ({}));
    return NextResponse.json(data);
  }

  const body = await response.arrayBuffer();
  const contentType = response.headers.get("content-type") || options.defaultContentType;
  const disposition = response.headers.get("content-disposition") || `attachment; filename="${options.fallbackFilename}"`;

  return new NextResponse(body, {
    headers: {
      "Content-Type": contentType,
      "Content-Disposition": disposition,
      "Cache-Control": "private, no-store",
    },
  });
}

/**
 * Shared ADMIN/SUPER_ADMIN session-authenticated proxy for NestJS bulk invoice
 * export preview (JSON) and `.zip` download endpoints.
 */
export async function proxyAdminBulkExport(
  request: Request,
  nestBasePath: string,
  fallbackZipName: string
): Promise<NextResponse> {
  return proxyAdminReportRequest(request, {
    previewPath: `${nestBasePath}/preview`,
    exportPath: nestBasePath,
    defaultContentType: "application/zip",
    fallbackFilename: fallbackZipName,
    errorLabel: "Failed to export invoices",
  });
}
