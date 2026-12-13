import { prisma } from "@matsrc/db";
import { getTrustedClientIp } from "@matsrc/db/lib/client-ip";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { createAdminInvite } from "@/lib/admin-invites";
import { hashPassword } from "@/lib/password";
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

  try {
    const invites = await prisma.adminInvite.findMany({
      where: { acceptedAt: null, revokedAt: null },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        email: true,
        name: true,
        menus: true,
        expiresAt: true,
        createdAt: true,
      },
    });
    return NextResponse.json({ invites });
  } catch {
    return NextResponse.json({ invites: [], migrationPending: true });
  }
}

export async function POST(request: NextRequest) {
  const session = await auth();
  const stepUp = await verifyNextStepUpAccess(session?.user as any, {
    requireSuperAdmin: true,
    prisma: prisma as any,
  });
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

  const result = await createAdminInvite(
    { prisma: prisma as any, hashPassword },
    {
      sessionEmail: stepUp.user.email,
      name: body.name,
      email: body.email,
      menus: body.menus,
      baseUrl,
    }
  );

  if (result.status === 201) {
    await emitAdminSecurityAlert({
      eventType: "ADMIN_INVITE_CREATED",
      severity: "P1",
      email: stepUp.user.email,
      ip: getTrustedClientIp(request.headers),
      details: { targetEmailDomain: (body.email || "").split("@")[1] || "" },
    });
  }

  return NextResponse.json(result.body, { status: result.status });
}

