import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { getBackendApiUrl, getWebServiceHeaders } from "@/lib/service-auth";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const session = await auth();
  const user = session?.user as { id?: string; email?: string | null; name?: string | null } | undefined;
  if (!user?.email) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const response = await fetch(`${getBackendApiUrl()}/builder/aggregation/pools/${params.id}/opt-out`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...getWebServiceHeaders(user),
      },
      body: JSON.stringify(body),
    });

    const data = await response.json().catch(() => ({}));
    return NextResponse.json(data, { status: response.status });
  } catch (error) {
    console.error("Aggregation opt-out proxy error:", error);
    return NextResponse.json({ error: "Failed to opt out of pool" }, { status: 500 });
  }
}
