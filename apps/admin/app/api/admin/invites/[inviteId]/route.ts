import { prisma } from "@matsrc/db";
import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { verifyNextStepUpAccess } from "@/lib/step-up";

export async function DELETE(
  _request: Request,
  { params }: { params: { inviteId: string } }
) {
  const session = await auth();
  const stepUp = await verifyNextStepUpAccess(session?.user as any, {
    requireSuperAdmin: true,
    prisma: prisma as any,
  });
  if (!stepUp.ok) {
    return NextResponse.json(stepUp.body, { status: stepUp.status });
  }

  const inviteId = (params.inviteId || "").trim();
  if (!inviteId || !/^[a-zA-Z0-9_-]{4,64}$/.test(inviteId)) {
    return NextResponse.json({ message: "Invalid invite ID" }, { status: 400 });
  }

  const updated = await prisma.adminInvite.updateMany({
    where: { id: inviteId, acceptedAt: null, revokedAt: null },
    data: { revokedAt: new Date() },
  });

  if (updated.count === 0) {
    return NextResponse.json({ message: "Invite not found or already closed" }, { status: 404 });
  }

  return NextResponse.json({ ok: true });
}

