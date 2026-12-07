import { OrderStatus, Prisma, type PrismaClient } from "@prisma/client";
import { lockAdvanceAccountRow, releaseAdvanceReservation } from "./advance-ledger";
import { closeAllSuppliersForCancelledOrder } from "./competing-supplier-closure";

export const ADMIN_CANCELLATION_REASONS = [
  { key: "SUPPLIER_UNABLE_TO_FULFIL", label: "Supplier unable to fulfil / stock-out after PO" },
  { key: "BUYER_REQUESTED", label: "Buyer requested cancellation" },
  { key: "PRICING_OR_SPEC_MISMATCH", label: "Pricing, GST, or specification mismatch" },
  { key: "LOGISTICS_OR_TIMELINE_FAILURE", label: "Delivery timeline or logistics issue" },
  { key: "PAYMENT_OR_CREDIT_HOLD", label: "Payment / credit verification hold" },
  { key: "DUPLICATE_OR_TEST_ORDER", label: "Duplicate or test order" },
  { key: "OTHER", label: "Other operational reason" },
] as const;

export type AdminCancellationReasonKey = (typeof ADMIN_CANCELLATION_REASONS)[number]["key"];

export function isAdminCancellationReasonKey(value: unknown): value is AdminCancellationReasonKey {
  return typeof value === "string" && ADMIN_CANCELLATION_REASONS.some((item) => item.key === value);
}

export function getAdminCancellationReasonLabel(key: AdminCancellationReasonKey): string {
  return ADMIN_CANCELLATION_REASONS.find((item) => item.key === key)?.label ?? "Admin operational reason";
}

export class AdminOrderCancellationError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "AdminOrderCancellationError";
    this.statusCode = statusCode;
  }
}

export type ValidateAdminCancellationInput = {
  reason?: unknown;
  otherDetail?: unknown;
  notes?: unknown;
  confirmText?: unknown;
  acknowledged?: unknown;
};

export type ValidatedAdminCancellationPayload = {
  reasonKey: AdminCancellationReasonKey;
  reasonLabel: string;
  otherDetail: string | null;
  notes: string | null;
};

/**
 * Enforces explicit multi-factor confirmation (selected reason, custom
 * explanation when "OTHER", explicit acknowledgment, and typed "CANCEL")
 * so admin order cancellation can never be triggered accidentally.
 */
export function validateAdminCancellationPayload(
  input: ValidateAdminCancellationInput
): ValidatedAdminCancellationPayload {
  if (!isAdminCancellationReasonKey(input.reason)) {
    throw new AdminOrderCancellationError("Please select a valid cancellation reason.", 400);
  }

  const otherDetail = typeof input.otherDetail === "string" ? input.otherDetail.trim() : "";
  if (input.reason === "OTHER" && !otherDetail) {
    throw new AdminOrderCancellationError("Please enter details for the selected cancellation reason.", 400);
  }

  if (input.acknowledged !== true) {
    throw new AdminOrderCancellationError(
      "Please confirm the cancellation impact acknowledgment checkbox.",
      400
    );
  }

  const normalizedConfirm = typeof input.confirmText === "string" ? input.confirmText.trim().toUpperCase() : "";
  if (normalizedConfirm !== "CANCEL") {
    throw new AdminOrderCancellationError('Please type "CANCEL" exactly to confirm order cancellation.', 400);
  }

  const notes = typeof input.notes === "string" ? input.notes.trim() : "";
  return {
    reasonKey: input.reason,
    reasonLabel: getAdminCancellationReasonLabel(input.reason),
    otherDetail: otherDetail || null,
    notes: notes || null,
  };
}

export function formatAdminCancellationNote(params: {
  adminLabel: string;
  reasonLabel: string;
  otherDetail?: string | null;
  notes?: string | null;
}): string {
  const detailParts = [params.otherDetail, params.notes].filter((v): v is string => Boolean(v && v.trim()));
  const reasonText =
    detailParts.length > 0 ? `${params.reasonLabel} (${detailParts.join(" · ")})` : params.reasonLabel;
  return `Cancelled by admin (${params.adminLabel}): ${reasonText}`;
}

export type CancelOrderByAdminParams = ValidateAdminCancellationInput & {
  orderId: string;
  adminUserId: string;
  adminLabel: string;
};

export type CancelOrderByAdminResult = {
  id: string;
  previousStatus: OrderStatus;
  status: OrderStatus;
  orderNumber: string | null;
  enquiryId: string | null;
  userId: string;
  cancelledPoNumbers: string[];
  cancelledInvoiceNumber: string | null;
  releasedAdvanceAmount: number;
  requiresManualRefundReview: boolean;
  notifiedSupplierIds: string[];
};

/**
 * Atomically cancels an order on behalf of Admin at any active stage
 * (including post-PO, post-payment, or in-transit orders) once explicit
 * confirmation checks pass. Stops supplier fulfilment, cancels any active
 * GENERATED buyer invoice, rejects pending payment/supplier-invoice reviews,
 * releases any ACTIVE advance reservation, and writes OrderTracking + AuditLog.
 */
export async function cancelOrderByAdmin(
  db: PrismaClient | Prisma.TransactionClient,
  params: CancelOrderByAdminParams
): Promise<CancelOrderByAdminResult> {
  const validated = validateAdminCancellationPayload(params);
  const trackingNote = formatAdminCancellationNote({
    adminLabel: params.adminLabel,
    reasonLabel: validated.reasonLabel,
    otherDetail: validated.otherDetail,
    notes: validated.notes,
  });

  const runTx = async (tx: any): Promise<CancelOrderByAdminResult> => {
    if (typeof tx.$queryRaw === "function") {
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${params.orderId} FOR UPDATE`;
    }

    const order = await tx.order.findUnique({
      where: { id: params.orderId },
      select: {
        id: true,
        userId: true,
        orderNumber: true,
        enquiryId: true,
        status: true,
        paymentStatus: true,
        purchaseOrders: { select: { id: true, poNumber: true, status: true } },
        invoice: { select: { id: true, invoiceNumber: true, status: true } },
        paymentVerification: { select: { id: true, status: true } },
        advanceReservation: { select: { id: true, status: true, amount: true } },
      },
    });

    if (!order) {
      throw new AdminOrderCancellationError("Order not found.", 404);
    }

    if (order.status === OrderStatus.CANCELLED) {
      throw new AdminOrderCancellationError("This order is already cancelled.", 400);
    }

    const now = new Date();
    const orderRef = order.orderNumber || order.enquiryId || order.id.slice(0, 8);
    const cancelledPoNumbers: string[] = (order.purchaseOrders ?? []).map((po: any) => po.poNumber);

    const updated = await tx.order.update({
      where: { id: order.id },
      data: { status: OrderStatus.CANCELLED },
      select: { id: true, status: true },
    });

    await tx.orderTracking.create({
      data: {
        orderId: order.id,
        status: OrderStatus.CANCELLED,
        note: trackingNote,
      },
    });

    const reasonSummary = [validated.reasonLabel, validated.otherDetail, validated.notes]
      .filter((v): v is string => Boolean(v && v.trim()))
      .join(" — ");

    const supplierClosure = await closeAllSuppliersForCancelledOrder(tx, {
      orderId: order.id,
      enquiryId: order.enquiryId,
      reason: reasonSummary,
      keyPrefix: "admin-cancelled-order",
      title: `Order Cancelled by Admin: ${orderRef}`,
      body: `Order ${orderRef} was cancelled by Buildohub Admin (${reasonSummary}). Please stop fulfilment/dispatch immediately.`,
    });

    if (typeof tx.supplierInvoice?.updateMany === "function") {
      await tx.supplierInvoice.updateMany({
        where: { orderId: order.id, status: "PENDING_REVIEW" },
        data: {
          status: "REJECTED",
          rejectedAt: now,
          rejectedBy: params.adminUserId,
          rejectionReason: `Order cancelled by admin: ${validated.reasonLabel}`,
        },
      });
    }

    if (order.paymentVerification?.status === "PENDING" && typeof tx.paymentVerification?.update === "function") {
      await tx.paymentVerification.update({
        where: { id: order.paymentVerification.id },
        data: {
          status: "REJECTED",
          reviewedAt: now,
          reviewedBy: params.adminUserId,
          rejectionReason: `Order cancelled by admin: ${validated.reasonLabel}`,
        },
      });
    }

    let cancelledInvoiceNumber: string | null = null;
    if (order.invoice?.status === "GENERATED" && typeof tx.invoice?.update === "function") {
      await tx.invoice.update({
        where: { id: order.invoice.id },
        data: { status: "CANCELLED" },
      });
      cancelledInvoiceNumber = order.invoice.invoiceNumber;
    }

    let releasedAdvanceAmount = 0;
    if (typeof tx.customerAdvanceAccount?.findFirst === "function") {
      const advanceAccount = await tx.customerAdvanceAccount.findFirst({
        where: { buyerId: order.userId },
        select: { id: true },
      });
      if (advanceAccount) {
        const locked = await lockAdvanceAccountRow(tx, advanceAccount.id);
        const released = await releaseAdvanceReservation(tx, {
          orderId: order.id,
          createdBy: params.adminUserId,
          reference: orderRef,
          currentAvailable: Number(locked.availableBalance),
          currentReserved: Number(locked.reservedBalance),
        });
        if (released) {
          releasedAdvanceAmount = released.amount;
        }
      }
    }

    const requiresManualRefundReview =
      order.paymentStatus === "PAID" ||
      order.paymentVerification?.status === "APPROVED" ||
      order.advanceReservation?.status === "CONSUMED";

    if (typeof tx.auditLog?.create === "function") {
      await tx.auditLog.create({
        data: {
          actorId: params.adminUserId,
          action: "ADMIN_ORDER_CANCELLED",
          entityType: "Order",
          entityId: order.id,
          metadata: {
            previousStatus: order.status,
            orderRef,
            reasonKey: validated.reasonKey,
            reasonLabel: validated.reasonLabel,
            otherDetail: validated.otherDetail,
            notes: validated.notes,
            cancelledPoNumbers,
            cancelledInvoiceNumber,
            releasedAdvanceAmount,
            requiresManualRefundReview,
            adminLabel: params.adminLabel,
          },
        },
      });
    }

    return {
      id: updated.id,
      previousStatus: order.status,
      status: updated.status,
      orderNumber: order.orderNumber,
      enquiryId: order.enquiryId,
      userId: order.userId,
      cancelledPoNumbers,
      cancelledInvoiceNumber,
      releasedAdvanceAmount,
      requiresManualRefundReview,
      notifiedSupplierIds: supplierClosure.notifiedSupplierIds,
    };
  };

  if (typeof (db as PrismaClient).$transaction === "function") {
    return (db as PrismaClient).$transaction((tx) => runTx(tx));
  }
  return runTx(db);
}
