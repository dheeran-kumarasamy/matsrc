import { prisma } from "@matsrc/db";
import { getTrustedClientIp } from "@matsrc/db/lib/client-ip";
import { consumeSlidingWindowRateLimit } from "@matsrc/db/lib/redis-rate-limit";
import { NextRequest, NextResponse } from "next/server";
import { acceptAdminInvite, inspectAdminInvite } from "@/lib/admin-invites";
import { hashPassword } from "@/lib/password";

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
  const result = await inspectAdminInvite({ prisma: prisma as any }, token);
  if (!result.ok) {
    return NextResponse.json({ message: result.message }, { status: result.status });
  }
  return NextResponse.json({ ok: true, invite: result.invite });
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

  const result = await acceptAdminInvite(
    { prisma: prisma as any, hashPassword },
    { token: body.token, password: body.password }
  );

  return NextResponse.json(result.body, { status: result.status });
}

