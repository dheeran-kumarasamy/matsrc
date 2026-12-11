import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { getBackendApiUrl, getWebServiceHeaders } from "@/lib/service-auth";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const session = await auth();
  const user = session?.user as { id?: string; email?: string | null; name?: string | null } | undefined;
  if (!user?.email) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const response = await fetch(`${getBackendApiUrl()}/builder/aggregation/pools/${params.id}`, {
      method: "GET",
      headers: {
        "Content-Type": "application/json",
        ...getWebServiceHeaders(user),
      },
      cache: "no-store",
    });

    const data = await response.json().catch(() => ({}));
    return NextResponse.json(data, { status: response.status });
  } catch (error) {
    console.error("Aggregation pool detail proxy error:", error);
    return NextResponse.json({ error: "Failed to fetch pool" }, { status: 500 });
  }
}
