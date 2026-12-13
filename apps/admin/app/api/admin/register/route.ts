import { prisma } from "@matsrc/db";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { hashPassword } from "@/lib/password";
import { registerAdminUser } from "@/lib/admin-register";
import { verifyNextStepUpAccess } from "@/lib/step-up";

export async function POST(request: NextRequest) {
  if (process.env.ALLOW_LEGACY_ADMIN_REGISTER !== "true") {
    return NextResponse.json(
      {
        message: "Direct admin registration is disabled. Use invite-only onboarding via /api/admin/invites.",
        code: "INVITE_REQUIRED",
      },
      { status: 410 }
    );
  }

  try {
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
      password?: string;
      menus?: string[];
    };

    const result = await registerAdminUser(
      { prisma, hashPassword },
      {
        sessionEmail: stepUp.user.email ?? null,
        name: body.name,
        email: body.email,
        password: body.password,
        menus: body.menus,
      }
    );

    return NextResponse.json(result.body, { status: result.status });
  } catch {
    return NextResponse.json({ message: "Registration failed" }, { status: 500 });
  }
}
