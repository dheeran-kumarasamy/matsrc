import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  SupplierNotApprovedError,
  assertSupplierApproved,
  assertSupplierCanTransitionOrder,
  isOrderAlreadyCommitted,
  isSupplierApproved,
  shouldDeactivateProductsForKycStatus,
} from "./supplier-approval";

describe("supplier-approval helpers", () => {
  it("treats only APPROVED kycStatus as approved", () => {
    assert.equal(isSupplierApproved("APPROVED"), true);
    assert.equal(isSupplierApproved("PENDING"), false);
    assert.equal(isSupplierApproved("REJECTED"), false);
    assert.equal(isSupplierApproved(null), false);
    assert.equal(isSupplierApproved(undefined), false);
  });

  it("throws SupplierNotApprovedError (403) with status-specific message for unapproved vendors", () => {
    assert.doesNotThrow(() => assertSupplierApproved("APPROVED", "list products"));

    assert.throws(
      () => assertSupplierApproved("PENDING", "list products"),
      (err: unknown) =>
        err instanceof SupplierNotApprovedError &&
        err.statusCode === 403 &&
        err.kycStatus === "PENDING" &&
        err.message.includes("pending Admin approval")
    );

    assert.throws(
      () => assertSupplierApproved("REJECTED", "submit quotations"),
      (err: unknown) =>
        err instanceof SupplierNotApprovedError &&
        err.statusCode === 403 &&
        err.kycStatus === "REJECTED" &&
        err.message.includes("rejected by Admin")
    );
  });

  it("deactivates products whenever vendor status moves to PENDING or REJECTED", () => {
    assert.equal(shouldDeactivateProductsForKycStatus("PENDING"), true);
    assert.equal(shouldDeactivateProductsForKycStatus("REJECTED"), true);
    assert.equal(shouldDeactivateProductsForKycStatus("APPROVED"), false);
    assert.equal(shouldDeactivateProductsForKycStatus(null), false);
  });

  it("allows completing already-issued POs/committed orders while blocking new acceptances", () => {
    assert.equal(
      isOrderAlreadyCommitted({ orderStatus: "PLACED", purchaseOrderStatuses: [] }),
      false
    );
    assert.equal(
      isOrderAlreadyCommitted({ orderStatus: "PLACED", purchaseOrderStatuses: ["ISSUED"] }),
      true
    );
    assert.equal(
      isOrderAlreadyCommitted({ orderStatus: "PROCESSING", purchaseOrderStatuses: [] }),
      true
    );

    // Unapproved vendor cannot accept a brand new enquiry (PLACED -> PROCESSING)
    assert.throws(
      () =>
        assertSupplierCanTransitionOrder({
          kycStatus: "REJECTED",
          currentStatus: "PLACED",
          nextStatus: "PROCESSING",
          hasIssuedPo: false,
        }),
      SupplierNotApprovedError
    );

    // Unapproved vendor cannot accept even if a PO check passes when nextStatus is PROCESSING
    assert.throws(
      () =>
        assertSupplierCanTransitionOrder({
          kycStatus: "PENDING",
          currentStatus: "PLACED",
          nextStatus: "PROCESSING",
          hasIssuedPo: true,
        }),
      SupplierNotApprovedError
    );

    // Unapproved vendor MAY decline a pending enquiry so Admin/next candidate can take it
    assert.doesNotThrow(() =>
      assertSupplierCanTransitionOrder({
        kycStatus: "PENDING",
        currentStatus: "PLACED",
        nextStatus: "CANCELLED",
        hasIssuedPo: false,
      })
    );

    // Unapproved vendor MAY dispatch/complete an already-issued PO / confirmed order
    assert.doesNotThrow(() =>
      assertSupplierCanTransitionOrder({
        kycStatus: "REJECTED",
        currentStatus: "PROCESSING",
        nextStatus: "DISPATCHED",
        hasIssuedPo: true,
      })
    );

    // Approved vendor may accept new orders
    assert.doesNotThrow(() =>
      assertSupplierCanTransitionOrder({
        kycStatus: "APPROVED",
        currentStatus: "PLACED",
        nextStatus: "PROCESSING",
        hasIssuedPo: false,
      })
    );
  });
});

