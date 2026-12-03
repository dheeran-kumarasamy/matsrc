import { NextResponse } from "next/server";
import {
  OrderStatus,
  closeAllSuppliersForCancelledOrder,
  lockAdvanceAccountRow,
  releaseAdvanceReservation,
} from "@matsrc/db";
import { getOrCreateBuilder, getUserCtx, prisma } from "@/lib/builder-db";
import {
  evaluateBuilderCancellationEligibility,
  formatBuilderCancellationNote,
  isCancellationReasonKey,
} from "@/lib/order-cancellation";

export const dynamic = "force-dynamic";

class CancellationConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CancellationConflictError";
  }
}

function isPoolLockedStatus(status?: string | null): boolean {
  return status === "LOCKED" || status === "FULFILLING" || status === "CLOSED";
}

// POST /api/builder/orders/[id]/cancel
//
// Builder-initiated enquiry cancellation: allowed at any stage before
// Purchase Order creation or Payment completion (PLACED or PROCESSING), while
// blocking cancellation if a payment verification screenshot is pending admin
// review or a PO/completed payment already exists.
export async function POST(request: Request, { params }: { params: { id: string } }) {
  try {
    const ctx = getUserCtx(request);
    const user = await getOrCreateBuilder(ctx.userId, ctx.email, ctx.name);

    const body = await request.json().catch(() => ({}));
    const reasonKey = isCancellationReasonKey(body?.reason) ? body.reason : null;
    const otherDetail = typeof body?.otherDetail === "string" ? body.otherDetail : null;

    // When the UI submits with explicit intentional confirmation fields,
    // validate both reason selection and typing "CANCEL" server-side while
    // preserving backward compatibility for callers posting an empty body.
    if (body?.confirmText !== undefined) {
      const normalizedConfirm = typeof body.confirmText === "string" ? body.confirmText.trim().toUpperCase() : "";
      if (normalizedConfirm !== "CANCEL") {
        return NextResponse.json(
          { error: 'Please type "CANCEL" to confirm enquiry cancellation.' },
          { status: 400 }
        );
      }
    }
    if (body?.requireReason === true && !reasonKey) {
      return NextResponse.json({ error: "Please select a reason for cancelling this enquiry." }, { status: 400 });
    }
    if (reasonKey === "OTHER" && body?.requireReason === true && !(otherDetail ?? "").trim()) {
      return NextResponse.json({ error: "Please enter a brief explanation for cancelling." }, { status: 400 });
    }

    // Order lookup is scoped to `userId: user.id` — a builder can only ever
    // find/cancel their OWN order.
    const order = await prisma.order.findFirst({
      where: { id: params.id, userId: user.id },
      select: {
        id: true,
        enquiryId: true,
        status: true,
        paymentStatus: true,
        aggregationPool: { select: { status: true } },
        purchaseOrders: { select: { id: true }, take: 1 },
        paymentVerification: { select: { status: true } },
      },
    });

    if (!order) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }

    const settledAdvanceTx =
      typeof prisma.customerAdvanceTransaction?.findFirst === "function"
        ? await prisma.customerAdvanceTransaction.findFirst({
            where: { orderId: order.id, type: "ORDER_PAYMENT", status: "APPROVED" },
            select: { id: true },
          })
        : null;

    const eligibility = evaluateBuilderCancellationEligibility({
      status: order.status,
      paymentStatus: order.paymentStatus,
      hasPurchaseOrder: (order.purchaseOrders?.length ?? 0) > 0,
      hasApprovedPaymentProof: order.paymentVerification?.status === "APPROVED",
      hasPendingPaymentVerification: order.paymentVerification?.status === "PENDING",
      hasSettledAdvancePayment: Boolean(settledAdvanceTx),
      isPoolLocked: isPoolLockedStatus(order.aggregationPool?.status),
    });

    if (!eligibility.allowed) {
      return NextResponse.json(
        { error: eligibility.reason ?? "This enquiry can no longer be cancelled." },
        { status: 400 }
      );
    }

    // Atomic cancellation transaction: lock the Order row (when $queryRaw is
    // present), re-verify pre-PO & pre-payment invariants, transition status
    // -> CANCELLED, close open supplier candidates/quotes, notify suppliers,
    // reject any pending-review SupplierInvoice, and release any active advance
    // balance reservation back to AVAILABLE.
    const updated = await prisma.$transaction(async (tx) => {
      if (typeof (tx as any).$queryRaw === "function") {
        await (tx as any).$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${order.id} FOR UPDATE`;
        const fresh = await tx.order.findFirst({
          where: { id: order.id, userId: user.id },
          select: {
            id: true,
            enquiryId: true,
            status: true,
            paymentStatus: true,
            aggregationPool: { select: { status: true } },
            purchaseOrders: { select: { id: true }, take: 1 },
            paymentVerification: { select: { status: true } },
          },
        });
        const freshAdvanceTx =
          typeof (tx as any).customerAdvanceTransaction?.findFirst === "function"
            ? await (tx as any).customerAdvanceTransaction.findFirst({
                where: { orderId: order.id, type: "ORDER_PAYMENT", status: "APPROVED" },
                select: { id: true },
              })
            : null;
        if (!fresh) {
          throw new CancellationConflictError("Order not found");
        }
        const freshEligibility = evaluateBuilderCancellationEligibility({
          status: fresh.status,
          paymentStatus: fresh.paymentStatus,
          hasPurchaseOrder: (fresh.purchaseOrders?.length ?? 0) > 0,
          hasApprovedPaymentProof: fresh.paymentVerification?.status === "APPROVED",
          hasPendingPaymentVerification: fresh.paymentVerification?.status === "PENDING",
          hasSettledAdvancePayment: Boolean(freshAdvanceTx),
          isPoolLocked: isPoolLockedStatus(fresh.aggregationPool?.status),
        });
        if (!freshEligibility.allowed) {
          throw new CancellationConflictError(
            freshEligibility.reason ?? "This enquiry can no longer be cancelled."
          );
        }
      }

      const cancelled = await tx.order.update({
        where: { id: order.id },
        data: { status: OrderStatus.CANCELLED },
        select: { id: true, status: true },
      });

      await tx.orderTracking.create({
        data: {
          orderId: order.id,
          status: OrderStatus.CANCELLED,
          note: formatBuilderCancellationNote(reasonKey, otherDetail),
        },
      });

      await closeAllSuppliersForCancelledOrder(tx as any, {
        orderId: order.id,
        enquiryId: order.enquiryId,
      });

      if (typeof (tx as any).supplierInvoice?.updateMany === "function") {
        await (tx as any).supplierInvoice.updateMany({
          where: { orderId: order.id, status: "PENDING_REVIEW" },
          data: {
            status: "REJECTED",
            rejectedAt: new Date(),
            rejectedBy: user.id,
            rejectionReason: "Enquiry cancelled by buyer",
          },
        });
      }

      const advanceAccount = await tx.customerAdvanceAccount.findFirst({
        where: { buyerId: user.id },
        select: { id: true },
      });
      if (advanceAccount) {
        const locked = await lockAdvanceAccountRow(tx as any, advanceAccount.id);
        await releaseAdvanceReservation(tx as any, {
          orderId: order.id,
          createdBy: user.id,
          currentAvailable: Number(locked.availableBalance),
          currentReserved: Number(locked.reservedBalance),
        });
      }

      return cancelled;
    });

    return NextResponse.json({ id: updated.id, status: updated.status });
  } catch (error) {
    if (error instanceof CancellationConflictError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("Order cancel POST error:", error);
    return NextResponse.json({ error: "Failed to cancel order" }, { status: 500 });
  }
}
