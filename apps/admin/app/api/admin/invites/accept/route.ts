import { getTrustedClientIp } from "@matsrc/db/lib/client-ip";
import { consumeSlidingWindowRateLimit } from "@matsrc/db/lib/redis-rate-limit";
import { NextRequest, NextResponse } from "next/server";
import { callAdminInternalApi } from "@/lib/internal-api";

export async function GET(request: NextRequest) {
  const ip = getTrustedClientIp(request.headers) ?? "unknown";
  const rl = await consumeSlidingWindowRateLimit({
    key: `admin:invite:inspect:${ip}`,
    limit: 20,
    windowMs: 15 * 60_000,
    failClosedOnOutage: true,
  });
  if (rl.unavailable) {
    return NextResponse.json({ message: "Rate limit store unavailable" }, { status: 503 });
  }
  if (!rl.allowed) {
    return NextResponse.json({ message: "Too many requests" }, { status: 429 });
  }

  const token = request.nextUrl.searchParams.get("token") || "";
  const res = await callAdminInternalApi(
    `/admin/internal-auth/invites/accept?token=${encodeURIComponent(token)}`,
    { method: "GET" }
  );
  if (!res.ok) {
    return NextResponse.json({ message: res.message }, { status: res.status });
  }
  return NextResponse.json(res.data);
}

export async function POST(request: NextRequest) {
  const ip = getTrustedClientIp(request.headers) ?? "unknown";
  const rl = await consumeSlidingWindowRateLimit({
    key: `admin:invite:accept:${ip}`,
    limit: 10,
    windowMs: 15 * 60_000,
    failClosedOnOutage: true,
  });
  if (rl.unavailable) {
    return NextResponse.json({ message: "Rate limit store unavailable" }, { status: 503 });
  }
  if (!rl.allowed) {
    return NextResponse.json({ message: "Too many requests" }, { status: 429 });
  }

  const body = (await request.json().catch(() => ({}))) as {
    token?: string;
    password?: string;
  };

  const res = await callAdminInternalApi("/admin/internal-auth/invites/accept", {
    method: "POST",
    body: { token: body.token, password: body.password },
  });
  if (!res.ok) {
    return NextResponse.json({ message: res.message }, { status: res.status });
  }
  return NextResponse.json(res.data, { status: 201 });
}
