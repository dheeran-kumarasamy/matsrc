import { NextResponse } from "next/server";
import { prisma, getOrCreateBuilder, resolveUserCtx } from "@/lib/builder-db";

export const dynamic = "force-dynamic";

// Backs the registration flow's onboarding step
// (apps/web/app/(auth)/auth/register/page.tsx): pins the Customer portal
// account role strictly to "BUILDER" (never permitting self-escalation to
// SUPPLIER or ADMIN) and saves optional WhatsApp number/consent.
export async function POST(request: Request) {
  try {
    const ctx = await resolveUserCtx(request);
    const user = await getOrCreateBuilder(ctx.userId, ctx.email, ctx.name);
    const body = await request.json().catch(() => ({}));

    const requestedRole = body?.role;
    if (requestedRole !== undefined && requestedRole !== "BUILDER") {
      return NextResponse.json({ message: "Invalid portal role." }, { status: 403 });
    }
    if (user.role && user.role !== "BUILDER") {
      return NextResponse.json({ message: "Invalid portal account role." }, { status: 403 });
    }

    const whatsappNumber: string | null = typeof body?.whatsappNumber === "string" ? body.whatsappNumber.trim() || null : null;
    const whatsappConsent = Boolean(body?.whatsappConsent);

    await prisma.user.update({
      where: { id: user.id },
      data: {
        role: "BUILDER",
        whatsappNumber,
      },
    });

    await prisma.notificationPreference.upsert({
      where: { userId: user.id },
      update: { whatsappEnabled: whatsappConsent },
      create: {
        userId: user.id,
        whatsappEnabled: whatsappConsent,
      },
    });

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error("set-role error:", error);
    if (error?.message === "UNAUTHENTICATED") {
      return NextResponse.json({ message: "Please sign in again." }, { status: 401 });
    }
    if (error?.code === "P2002") {
      return NextResponse.json(
        { message: "This WhatsApp number is already in use by another account" },
        { status: 409 }
      );
    }
    return NextResponse.json({ message: "Failed to save your details" }, { status: 500 });
  }
}
