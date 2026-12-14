import { auth } from "@/auth";
import { getBackendApiUrl, getWebServiceHeaders } from "@/lib/service-auth";

const ALLOWED_BUILDER_PROXY_PATH = /^builder\/[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/;

const BLOCKED_PO_APPROVE_PROXY = /^builder\/purchase-orders\/[^/]+\/approve$/i;

function validateSlug(slugSegments: string[] | undefined): string | null {
  const slug = (slugSegments ?? []).join("/");
  if (!slug || slug.includes("..") || slug.includes("\\") || slug.includes("\0")) {
    return null;
  }
  if (!ALLOWED_BUILDER_PROXY_PATH.test(slug)) {
    return null;
  }
  if (BLOCKED_PO_APPROVE_PROXY.test(slug)) {
    return null;
  }
  return slug;
}

async function handleProxy(
  req: Request,
  { params }: { params: { slug: string[] } }
): Promise<Response> {
  const session = await auth();
  const user = session?.user as { id?: string; email?: string | null; name?: string | null; role?: string } | undefined;

  if (!user?.email) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const slug = validateSlug(params.slug);
  if (!slug) {
    return Response.json({ error: "Forbidden route" }, { status: 403 });
  }

  const backendUrl = getBackendApiUrl();
  const url = new URL(req.url);
  const query = url.search || "";
  const upstreamUrl = `${backendUrl}/${slug}${query}`;

  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...getWebServiceHeaders(user),
    };

    const init: RequestInit = {
      method: req.method,
      headers,
      cache: "no-store",
    };

    if (req.method === "POST") {
      const body = await req.json().catch(() => ({}));
      init.body = JSON.stringify(body);
    }

    const response = await fetch(upstreamUrl, init);
    if (response.status === 204) {
      return new Response(null, { status: 204 });
    }

    const data = await response.json().catch(() => ({}));
    return Response.json(data, { status: response.status });
  } catch (error) {
    console.error("API proxy error:", error);
    return Response.json({ error: "Failed to proxy request to backend API" }, { status: 500 });
  }
}

export const GET = handleProxy;
export const POST = handleProxy;
export const DELETE = handleProxy;
