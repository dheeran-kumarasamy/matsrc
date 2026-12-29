export type SupplierKycStatus = "PENDING" | "APPROVED" | "REJECTED" | string | null | undefined;

export const APPROVED_SUPPLIER_USER_WHERE = {
  user: { kycStatus: "APPROVED" as const },
} as const;

export const APPROVED_SUPPLIER_PRODUCT_WHERE = {
  supplier: { user: { kycStatus: "APPROVED" as const } },
} as const;

export class SupplierNotApprovedError extends Error {
  readonly statusCode = 403;
  readonly kycStatus: string;

  constructor(kycStatus: SupplierKycStatus, action = "perform this action") {
    const normalized = String(kycStatus ?? "PENDING").toUpperCase();
    const message =
      normalized === "REJECTED"
        ? `Your vendor account was rejected by Admin. You cannot ${action} until your account is approved.`
        : `Your vendor account is pending Admin approval. You cannot ${action} until your KYC is approved.`;
    super(message);
    this.name = "SupplierNotApprovedError";
    this.kycStatus = normalized;
  }
}

export function isSupplierApproved(kycStatus: SupplierKycStatus): boolean {
  return kycStatus === "APPROVED";
}

export function assertSupplierApproved(
  kycStatus: SupplierKycStatus,
  action = "perform this action"
): void {
  if (!isSupplierApproved(kycStatus)) {
    throw new SupplierNotApprovedError(kycStatus, action);
  }
}

export function shouldDeactivateProductsForKycStatus(kycStatus: SupplierKycStatus): boolean {
  return kycStatus === "PENDING" || kycStatus === "REJECTED";
}

export const ISSUED_PO_STATUSES = [
  "ISSUED",
  "ACKNOWLEDGED",
  "FULFILLED",
] as const;

export function isOrderAlreadyCommitted(params: {
  orderStatus?: string | null;
  purchaseOrderStatuses?: Array<string | null | undefined> | null;
}): boolean {
  if (
    params.orderStatus &&
    params.orderStatus !== "PLACED" &&
    params.orderStatus !== "CANCELLED"
  ) {
    return true;
  }
  if (Array.isArray(params.purchaseOrderStatuses)) {
    return params.purchaseOrderStatuses.some(
      (status) => status != null && (ISSUED_PO_STATUSES as readonly string[]).includes(status)
    );
  }
  return false;
}

/**
 * Checks whether a supplier may perform an order status transition under the
 * approved-vendor rule:
 * - APPROVED vendors can perform any otherwise-valid transition.
 * - Unapproved (PENDING/REJECTED) vendors may NOT accept new orders
 *   (PLACED -> PROCESSING), may decline/cancel a pending enquiry so Admin or
 *   the next candidate can take it, and may continue fulfilling already-issued
 *   POs / already-confirmed orders.
 */
export function assertSupplierCanTransitionOrder(params: {
  kycStatus: SupplierKycStatus;
  currentStatus: string;
  nextStatus: string;
  hasIssuedPo?: boolean;
}): void {
  if (isSupplierApproved(params.kycStatus)) {
    return;
  }
  if (params.nextStatus === "CANCELLED") {
    return;
  }
  const committed = isOrderAlreadyCommitted({
    orderStatus: params.currentStatus,
    purchaseOrderStatuses: params.hasIssuedPo ? ["ISSUED"] : [],
  });
  if (params.nextStatus === "PROCESSING" || !committed) {
    throw new SupplierNotApprovedError(
      params.kycStatus,
      "accept new orders"
    );
  }
}

export function supplierApprovalMessage(
  kycStatus: SupplierKycStatus,
  action = "perform this action"
): string {
  return new SupplierNotApprovedError(kycStatus, action).message;
}

