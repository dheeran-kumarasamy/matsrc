import { OrderStatus } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import {
  AdminOrderCancellationError,
  cancelOrderByAdmin,
  formatAdminCancellationNote,
  validateAdminCancellationPayload,
} from "./admin-order-cancellation";

function makeTxDb(orderOverrides: Record<string, any> = {}, extra: { hasActiveReservation?: boolean } = {}) {
  const orderRecord = {
    id: "order-1",
    userId: "buyer-1",
    orderNumber: "OD/2609/00007",
    enquiryId: "EQ/2609/00007",
    status: OrderStatus.PROCESSING,
    paymentStatus: "PAID",
    purchaseOrders: [{ id: "po-1", poNumber: "PO-2026-00012", status: "ISSUED" }],
    invoice: { id: "inv-1", invoiceNumber: "INV-2026-00008", status: "GENERATED" },
    paymentVerification: { id: "pv-1", status: "PENDING" },
    advanceReservation: extra.hasActiveReservation
      ? { id: "res-1", status: "ACTIVE", amount: 5000 }
      : null,
    selectedSupplier: { id: "sup-1", userId: "user-sup-1", companyName: "Alpha Steel" },
    ...orderOverrides,
  };

  const tx: any = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
      const sql = strings.join(" ");
      if (sql.includes('"CustomerAdvanceAccount"')) {
        return [{ id: "adv-1", availableBalance: 2000, reservedBalance: 5000 }];
      }
      return [{ id: orderRecord.id }];
    }),
    order: {
      findUnique: vi.fn(async (args: any) => {
        if (args?.select?.selectedSupplier || args?.select?.purchaseOrders?.select?.supplier) {
          return {
            selectedSupplier: orderRecord.selectedSupplier,
            purchaseOrders: orderRecord.selectedSupplier ? [{ supplier: orderRecord.selectedSupplier }] : [],
          };
        }
        return orderRecord.id === args?.where?.id ? orderRecord : null;
      }),
      update: vi.fn(async ({ data }: any) => ({
        id: orderRecord.id,
        status: data.status,
      })),
    },
    orderTracking: { create: vi.fn(async () => ({ id: "trk-1" })) },
    orderItem: {
      findMany: vi.fn(async () => [{ supplier: orderRecord.selectedSupplier }]),
    },
    orderItemSupplierCandidate: {
      findMany: vi.fn(async () => []),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    supplierQuote: {
      findMany: vi.fn(async () => []),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    notification: {
      findFirst: vi.fn(async () => null),
      create: vi.fn(async () => ({ id: "notif-1" })),
    },
    supplierInvoice: {
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    paymentVerification: {
      update: vi.fn(async () => ({ id: "pv-1", status: "REJECTED" })),
    },
    invoice: {
      update: vi.fn(async () => ({ id: "inv-1", status: "CANCELLED" })),
    },
    customerAdvanceAccount: {
      findFirst: vi.fn(async () => (extra.hasActiveReservation ? { id: "adv-1" } : null)),
      update: vi.fn(async () => ({ id: "adv-1", availableBalance: 7000, reservedBalance: 0 })),
    },
    advanceReservation: {
      findUnique: vi.fn(async () =>
        extra.hasActiveReservation
          ? { id: "res-1", advanceAccountId: "adv-1", orderId: orderRecord.id, amount: 5000, status: "ACTIVE" }
          : null
      ),
      update: vi.fn(async () => ({ id: "res-1", status: "RELEASED" })),
    },
    customerAdvanceTransaction: {
      create: vi.fn(async () => ({ id: "ctx-1" })),
    },
    auditLog: {
      create: vi.fn(async () => ({ id: "audit-1" })),
    },
  };

  tx.$transaction = vi.fn(async (cb: (client: any) => Promise<any>) => cb(tx));
  return tx;
}

describe("validateAdminCancellationPayload", () => {
  it("accepts a valid reason, acknowledgment, and typed CANCEL", () => {
    const result = validateAdminCancellationPayload({
      reason: "SUPPLIER_UNABLE_TO_FULFIL",
      notes: "Confirmed with supplier lead",
      acknowledged: true,
      confirmText: " cancel ",
    });

    expect(result).toEqual({
      reasonKey: "SUPPLIER_UNABLE_TO_FULFIL",
      reasonLabel: "Supplier unable to fulfil / stock-out after PO",
      otherDetail: null,
      notes: "Confirmed with supplier lead",
    });
  });

  it("rejects missing confirmation text, unchecked acknowledgment, or OTHER without details", () => {
    expect(() =>
      validateAdminCancellationPayload({
        reason: "BUYER_REQUESTED",
        acknowledged: false,
        confirmText: "CANCEL",
      })
    ).toThrowError(AdminOrderCancellationError);

    expect(() =>
      validateAdminCancellationPayload({
        reason: "BUYER_REQUESTED",
        acknowledged: true,
        confirmText: "NO",
      })
    ).toThrowError(AdminOrderCancellationError);

    expect(() =>
      validateAdminCancellationPayload({
        reason: "OTHER",
        otherDetail: "   ",
        acknowledged: true,
        confirmText: "CANCEL",
      })
    ).toThrowError(AdminOrderCancellationError);
  });
});

describe("cancelOrderByAdmin", () => {
  it("cancels an order even after PO issue, Invoice generation, and DISPATCHED status", async () => {
    const tx = makeTxDb(
      {
        status: OrderStatus.DISPATCHED,
        paymentStatus: "PAID",
      },
      { hasActiveReservation: true }
    );

    const res = await cancelOrderByAdmin(tx, {
      orderId: "order-1",
      adminUserId: "admin-1",
      adminLabel: "Admin Priya",
      reason: "SUPPLIER_UNABLE_TO_FULFIL",
      notes: "Vehicle breakdown & buyer agreed offline",
      acknowledged: true,
      confirmText: "CANCEL",
    });

    expect(res.status).toBe(OrderStatus.CANCELLED);
    expect(res.previousStatus).toBe(OrderStatus.DISPATCHED);
    expect(res.cancelledPoNumbers).toEqual(["PO-2026-00012"]);
    expect(res.cancelledInvoiceNumber).toBe("INV-2026-00008");
    expect(res.releasedAdvanceAmount).toBe(5000);
    expect(res.requiresManualRefundReview).toBe(true);
    expect(res.notifiedSupplierIds).toEqual(["sup-1"]);

    expect(tx.order.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "order-1" },
        data: { status: OrderStatus.CANCELLED },
      })
    );
    expect(tx.orderTracking.create).toHaveBeenCalledWith({
      data: {
        orderId: "order-1",
        status: OrderStatus.CANCELLED,
        note: formatAdminCancellationNote({
          adminLabel: "Admin Priya",
          reasonLabel: "Supplier unable to fulfil / stock-out after PO",
          notes: "Vehicle breakdown & buyer agreed offline",
        }),
      },
    });
    expect(tx.invoice.update).toHaveBeenCalledWith({
      where: { id: "inv-1" },
      data: { status: "CANCELLED" },
    });
    expect(tx.supplierInvoice.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.paymentVerification.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pv-1" },
        data: expect.objectContaining({ status: "REJECTED" }),
      })
    );
    expect(tx.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          idempotencyKey: "admin-cancelled-order:order-1:sup-1",
          title: "Order Cancelled by Admin: OD/2609/00007",
        }),
      })
    );
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "ADMIN_ORDER_CANCELLED",
          entityType: "Order",
          entityId: "order-1",
        }),
      })
    );
  });

  it("rejects already-cancelled orders without repeating side effects", async () => {
    const tx = makeTxDb({ status: OrderStatus.CANCELLED });

    await expect(
      cancelOrderByAdmin(tx, {
        orderId: "order-1",
        adminUserId: "admin-1",
        adminLabel: "Admin Priya",
        reason: "DUPLICATE_OR_TEST_ORDER",
        acknowledged: true,
        confirmText: "CANCEL",
      })
    ).rejects.toThrowError("This order is already cancelled.");

    expect(tx.order.update).not.toHaveBeenCalled();
  });

  it("rejects missing order with 404 statusCode", async () => {
    const tx = makeTxDb();
    await expect(
      cancelOrderByAdmin(tx, {
        orderId: "non-existent",
        adminUserId: "admin-1",
        adminLabel: "Admin Priya",
        reason: "DUPLICATE_OR_TEST_ORDER",
        acknowledged: true,
        confirmText: "CANCEL",
      })
    ).rejects.toMatchObject({
      name: "AdminOrderCancellationError",
      statusCode: 404,
    });
  });
});
