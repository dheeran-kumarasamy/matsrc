import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { verifyNextStepUpAccess } from "@/lib/step-up";
import {
  AdminOrderCancellationError,
  cancelOrderByAdmin,
  notifyCustomerOrderStatusChanged,
  prisma,
} from "@matsrc/db";

export const dynamic = "force-dynamic";

// POST /api/admin/orders/[orderId]/cancel
//
// Intentional admin-initiated order cancellation allowed at any active stage
// (including after PO issuance, payment verification, or dispatch). Enforces
// explicit multi-step confirmation server-side via cancelOrderByAdmin.
export async function POST(request: Request, { params }: { params: { orderId: string } }) {
  const session = await auth();
  const stepUp = await verifyNextStepUpAccess(session?.user as any, {
    prisma: prisma as any,
  });
  if (!stepUp.ok) {
    return NextResponse.json(stepUp.body, { status: stepUp.status });
  }
  const user = stepUp.user;

  try {
    const body = await request.json().catch(() => ({}));
    const adminUserId = user.id || user.email || "admin";
    const adminLabel = user.name || user.email || "Admin";

    const result = await cancelOrderByAdmin(prisma, {
      orderId: params.orderId,
      adminUserId,
      adminLabel,
      reason: body?.reason,
      otherDetail: body?.otherDetail,
      notes: body?.notes,
      confirmText: body?.confirmText,
      acknowledged: body?.acknowledged,
    });

    try {
      await notifyCustomerOrderStatusChanged(prisma as any, {
        orderId: result.id,
        previousStatus: result.previousStatus,
        newStatus: result.status,
      });
    } catch (err) {
      console.error(`Failed to notify customer of admin cancellation for order ${result.id}:`, err);
    }

    return NextResponse.json({
      id: result.id,
      status: result.status,
      orderNumber: result.orderNumber,
      enquiryId: result.enquiryId,
      cancelledPoNumbers: result.cancelledPoNumbers,
      cancelledInvoiceNumber: result.cancelledInvoiceNumber,
      releasedAdvanceAmount: result.releasedAdvanceAmount,
      requiresManualRefundReview: result.requiresManualRefundReview,
    });
  } catch (error) {
    if (error instanceof AdminOrderCancellationError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error("Admin order cancel POST error:", error);
    return NextResponse.json({ error: "Failed to cancel order." }, { status: 500 });
  }
}
