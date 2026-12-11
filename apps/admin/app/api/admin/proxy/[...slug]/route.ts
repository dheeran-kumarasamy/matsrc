import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { getBackendApiUrl, isAllowedAdminProxyRoute, MAX_BODY_BYTES } from "@/lib/admin-proxy";
import { getAdminServiceHeaders, type ServiceUserIdentity } from "@/lib/service-auth";

export const dynamic = "force-dynamic";

async function handleProxy(
  request: NextRequest,
  { params }: { params: { slug: string[] } }
): Promise<NextResponse> {
  const session = await auth();
  const user = session?.user as ServiceUserIdentity | undefined;

  if (!user?.email) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  if (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN") {
    return NextResponse.json({ message: "Forbidden" }, { status: 403 });
  }

  const slug = (params.slug || []).join("/");
  if (!isAllowedAdminProxyRoute(slug, request.method)) {
    return NextResponse.json({ message: "Forbidden route" }, { status: 403 });
  }

  const search = request.nextUrl.search || "";
  const upstreamUrl = `${getBackendApiUrl()}/${slug}${search}`;
  const headers: Record<string, string> = {
    ...getAdminServiceHeaders(user),
  };

  let body: string | undefined;
  if (request.method !== "GET" && request.method !== "HEAD" && request.method !== "DELETE") {
    const rawBody = await request.text();
    if (Buffer.byteLength(rawBody, "utf8") > MAX_BODY_BYTES) {
      return NextResponse.json({ message: "Payload too large" }, { status: 413 });
    }
    if (rawBody) {
      headers["Content-Type"] = request.headers.get("content-type") || "application/json";
      body = rawBody;
    }
  }

  try {
    const response = await fetch(upstreamUrl, {
      method: request.method,
      headers,
      body,
      cache: "no-store",
    });

    if (response.status === 204) {
      return new NextResponse(null, { status: 204 });
    }

    const text = await response.text();
    let payload: unknown = {};
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = { message: text };
      }
    }

    return NextResponse.json(payload, { status: response.status });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Upstream Admin API request failed";
    return NextResponse.json({ message }, { status: 502 });
  }
}

export const GET = handleProxy;
export const POST = handleProxy;
export const PATCH = handleProxy;
export const PUT = handleProxy;
export const DELETE = handleProxy;

