import { NextResponse } from "next/server";
import { auth } from "@/auth";
import {
  AdminOrderCancellationError,
  cancelOrderByAdmin,
  notifyCustomerOrderStatusChanged,
  prisma,
} from "@matsrc/db";

export const dynamic = "force-dynamic";

async function requireAdmin() {
  const session = await auth();
  const user = session?.user as { id?: string; email?: string | null; name?: string | null; role?: string } | undefined;
  if (!user?.email || (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN")) {
    return null;
  }
  return user;
}

// POST /api/admin/orders/[orderId]/cancel
//
// Intentional admin-initiated order cancellation allowed at any active stage
// (including after PO issuance, payment verification, or dispatch). Enforces
// explicit multi-step confirmation server-side via cancelOrderByAdmin.
export async function POST(request: Request, { params }: { params: { orderId: string } }) {
  const user = await requireAdmin();
  if (!user?.email) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const body = await request.json().catch(() => ({}));
    const adminUserId = user.id || user.email;
    const adminLabel = user.name || user.email;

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
