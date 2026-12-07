import { describe, expect, it } from "vitest";
import {
  builderCancellationRejectionReason,
  evaluateBuilderCancellationEligibility,
  isBuilderCancellableOrderStatus,
  resolveCancellationActorFromTracking,
  type OrderStatus,
} from "./order-cancellation";

describe("isBuilderCancellableOrderStatus", () => {
  it("allows status-level cancellation while the order is PLACED or PROCESSING", () => {
    expect(isBuilderCancellableOrderStatus("PLACED")).toBe(true);
    expect(isBuilderCancellableOrderStatus("PROCESSING")).toBe(true);
  });

  const irreversibleStatuses: OrderStatus[] = ["DISPATCHED", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"];
  it.each(irreversibleStatuses)("rejects cancellation once the order has reached %s", (status) => {
    expect(isBuilderCancellableOrderStatus(status)).toBe(false);
  });
});

describe("evaluateBuilderCancellationEligibility", () => {
  it("allows PLACED and PROCESSING enquiries before PO creation or payment completion", () => {
    expect(
      evaluateBuilderCancellationEligibility({
        status: "PLACED",
        paymentStatus: "PENDING",
        hasPurchaseOrder: false,
      })
    ).toEqual({ allowed: true, reason: null });

    expect(
      evaluateBuilderCancellationEligibility({
        status: "PROCESSING",
        paymentStatus: "PENDING",
        hasPurchaseOrder: false,
      })
    ).toEqual({ allowed: true, reason: null });
  });

  it("blocks cancellation when a Purchase Order already exists", () => {
    const res = evaluateBuilderCancellationEligibility({
      status: "PROCESSING",
      paymentStatus: "PENDING",
      hasPurchaseOrder: true,
    });
    expect(res.allowed).toBe(false);
    expect(res.reason).toMatch(/purchase order/i);
  });

  it("blocks cancellation when payment has already been completed", () => {
    expect(
      evaluateBuilderCancellationEligibility({
        status: "PROCESSING",
        paymentStatus: "PAID",
        hasPurchaseOrder: false,
      }).allowed
    ).toBe(false);

    expect(
      evaluateBuilderCancellationEligibility({
        status: "PROCESSING",
        paymentStatus: "PENDING",
        hasPurchaseOrder: false,
        hasApprovedPaymentProof: true,
      }).allowed
    ).toBe(false);

    expect(
      evaluateBuilderCancellationEligibility({
        status: "PROCESSING",
        paymentStatus: "PENDING",
        hasPurchaseOrder: false,
        hasSettledAdvancePayment: true,
      }).allowed
    ).toBe(false);
  });

  it("blocks cancellation while payment verification is pending admin review", () => {
    const byStatus = evaluateBuilderCancellationEligibility({
      status: "PROCESSING",
      paymentStatus: "PENDING_VERIFICATION",
      hasPurchaseOrder: false,
    });
    expect(byStatus.allowed).toBe(false);
    expect(byStatus.reason).toMatch(/pending admin verification/i);

    const byProof = evaluateBuilderCancellationEligibility({
      status: "PROCESSING",
      paymentStatus: "PENDING",
      hasPurchaseOrder: false,
      hasPendingPaymentVerification: true,
    });
    expect(byProof.allowed).toBe(false);
    expect(byProof.reason).toMatch(/pending admin verification/i);
  });
});

describe("resolveCancellationActorFromTracking", () => {
  it("distinguishes builder cancellation from supplier decline", () => {
    expect(
      resolveCancellationActorFromTracking([
        { status: "CANCELLED", note: "Cancelled by builder — Reason: No longer required" },
      ])
    ).toBe("BUILDER");

    expect(
      resolveCancellationActorFromTracking([
        { status: "CANCELLED", note: "All eligible suppliers declined this enquiry" },
      ])
    ).toBe("SUPPLIER");

    expect(
      resolveCancellationActorFromTracking([
        { status: "CANCELLED", note: "Cancelled by admin (ops@buildohub.in): Buyer requested cancellation" },
      ])
    ).toBe("ADMIN");
  });
});

describe("builderCancellationRejectionReason", () => {
  it("gives an 'already cancelled' message for an already-CANCELLED order", () => {
    expect(builderCancellationRejectionReason("CANCELLED")).toMatch(/already cancelled/i);
  });

  it("gives a generic 'too late to cancel' message for any other non-cancellable status", () => {
    expect(builderCancellationRejectionReason("DELIVERED")).toMatch(/no longer be cancelled/i);
    expect(builderCancellationRejectionReason("DISPATCHED")).toMatch(/no longer be cancelled/i);
  });
});
