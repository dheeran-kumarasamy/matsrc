import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { getAdminServerHeaders, ServiceUserIdentity } from "@/lib/service-auth";

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000/api";

export async function proxyAdminPost(request: NextRequest, backendPath: string): Promise<NextResponse> {
  const session = await auth();
  const user = session?.user as ServiceUserIdentity | undefined;

  if (!user?.email) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  if (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN") {
    return NextResponse.json({ message: "Forbidden" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ message: "Invalid JSON request body" }, { status: 400 });
  }

  try {
    const response = await fetch(`${API_BASE_URL}${backendPath}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...getAdminServerHeaders(user),
      },
      body: JSON.stringify(body),
      cache: "no-store",
    });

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
