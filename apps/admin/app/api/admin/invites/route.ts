import { getTrustedClientIp } from "@matsrc/db/lib/client-ip";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { callAdminInternalApi } from "@/lib/internal-api";
import { emitAdminSecurityAlert } from "@/lib/security-alerts";
import { verifyNextStepUpAccess } from "@/lib/step-up";

export async function GET() {
  const session = await auth();
  const user = session?.user as { email?: string | null; role?: string } | undefined;
  if (!user?.email) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }
  if (user.role !== "SUPER_ADMIN") {
    return NextResponse.json({ message: "Forbidden" }, { status: 403 });
  }

  const res = await callAdminInternalApi<{ pendingInvites: any[] }>("/admin/internal-auth/access-overview", {
    actor: user,
  });
  if (!res.ok) {
    return NextResponse.json({ message: res.message }, { status: res.status });
  }
  return NextResponse.json({ invites: res.data.pendingInvites ?? [] });
}

export async function POST(request: NextRequest) {
  const session = await auth();
  const stepUp = await verifyNextStepUpAccess(session?.user as any, { requireSuperAdmin: true });
  if (!stepUp.ok) {
    return NextResponse.json(stepUp.body, { status: stepUp.status });
  }

  const body = (await request.json().catch(() => ({}))) as {
    name?: string;
    email?: string;
    menus?: string[];
  };

  const baseUrl =
    process.env.NEXTAUTH_URL?.trim() ||
    `${request.nextUrl.protocol}//${request.headers.get("host") || "admin.buildohub.in"}`;

  const res = await callAdminInternalApi("/admin/internal-auth/invites", {
    method: "POST",
    body: {
      name: body.name,
      email: body.email,
      menus: body.menus,
      baseUrl,
    },
    actor: stepUp.user,
  });

  if (!res.ok) {
    return NextResponse.json({ message: res.message, code: res.code }, { status: res.status });
  }

  await emitAdminSecurityAlert({
    eventType: "ADMIN_INVITE_CREATED",
    severity: "P1",
    email: stepUp.user.email,
    ip: getTrustedClientIp(request.headers),
    details: { targetEmailDomain: (body.email || "").split("@")[1] || "" },
  });

  return NextResponse.json(res.data, { status: 201 });
}
