import { prisma } from "@matsrc/db";
import { ensureSupplierContext } from "./supplier-data";
import { resolveSupplierOrderReference } from "./order-display";
import { getBuyerDisplayName } from "./buyer-display";

export type SupplierPurchaseOrderRow = {
  id: string;
  poNumber: string;
  status: "DRAFT" | "ISSUED" | "ACKNOWLEDGED" | "FULFILLED";
  version: number;
  buyerName: string;
  orderId: string;
  // S15: canonical supplier-facing Order reference for the Order this PO
  // was issued against (orderNumber ?? enquiryId, never the raw `orderId`
  // above) — see apps/supplier/lib/order-display.ts. The PO's own
  // `poNumber` is a completely separate identifier series and is
  // unaffected.
  orderReference: string;
  total: number;
  itemCount: number;
  approvedAt: string | null;
  createdAt: string;
};

export type SupplierPurchaseOrderDetail = SupplierPurchaseOrderRow & {
  approvedBy: string | null;
  notes: string | null;
  lineItems: Array<{
    id: string;
    productName: string;
    unit: string;
    quantity: number;
    unitPrice: number;
    tax: number;
    // The GST rate (percentage) used to compute `tax` above — null only
    // for pre-migration line items created before this column existed
    // (see PurchaseOrderLineItem's doc comment in schema.prisma); the UI
    // must show a generic "Tax" label for those rather than fabricating
    // a rate.
    taxRatePercent: number | null;
    deliveryDate: string | null;
    fulfilledQuantity: number;
    lineTotal: number;
  }>;
  // Explicit subtotal/GST breakdown — mirrors the Invoice's own
  // subtotal/taxAmount so the PO detail page can show the same
  // "Subtotal + GST = Total" structure instead of folding tax silently
  // into a single Total figure.
  subtotal: number;
  taxAmount: number;
  exportUrl: string;
};

function toNumber(value: unknown): number {
  return value === null || value === undefined ? 0 : Number(value);
}

// UF-04 (supplier side): Purchase Orders issued by builders, awaiting/after acknowledgement.
// Mirrors apps/web PO data shape so both portals present a consistent, auditable PO record.
export async function getSupplierPurchaseOrders(email: string): Promise<SupplierPurchaseOrderRow[]> {
  const { supplierProfile } = await ensureSupplierContext(email);

  const purchaseOrders = await prisma.purchaseOrder.findMany({
    where: { supplierId: supplierProfile.id },
    include: {
      builder: true,
      lineItems: true,
      order: { select: { enquiryId: true, orderNumber: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  return purchaseOrders.map((po, idx) => ({
    id: po.id,
    poNumber: po.poNumber,
    status: po.status,
    version: po.version,
    buyerName: getBuyerDisplayName(po.builder.name ?? po.builder.email, po.builder.id, idx),
    orderId: po.orderId,
    orderReference: resolveSupplierOrderReference(po.order),
    total: po.lineItems.reduce((acc, li) => acc + toNumber(li.unitPrice) * li.quantity + toNumber(li.tax), 0),
    itemCount: po.lineItems.length,
    approvedAt: po.approvedAt ? po.approvedAt.toISOString() : null,
    createdAt: po.createdAt.toISOString(),
  }));
}

export async function getSupplierPurchaseOrderDetail(
  id: string,
  email: string
): Promise<SupplierPurchaseOrderDetail | null> {
  const { supplierProfile } = await ensureSupplierContext(email);

  const po = await prisma.purchaseOrder.findFirst({
    where: { id, supplierId: supplierProfile.id },
    include: {
      builder: true,
      lineItems: { include: { product: true } },
      order: { select: { enquiryId: true, orderNumber: true } },
    },
  });

  if (!po) return null;

  const lineItems = po.lineItems.map((li) => ({
    id: li.id,
    productName: li.product.name,
    unit: li.product.unit,
    quantity: li.quantity,
    unitPrice: toNumber(li.unitPrice),
    tax: toNumber(li.tax),
    taxRatePercent: li.taxRatePercent !== null && li.taxRatePercent !== undefined ? toNumber(li.taxRatePercent) : null,
    deliveryDate: li.deliveryDate ? li.deliveryDate.toISOString() : null,
    fulfilledQuantity: li.fulfilledQuantity,
    lineTotal: toNumber(li.unitPrice) * li.quantity + toNumber(li.tax),
  }));

  return {
    id: po.id,
    poNumber: po.poNumber,
    status: po.status,
    version: po.version,
    buyerName: getBuyerDisplayName(po.builder.name ?? po.builder.email, po.builder.id),
    orderId: po.orderId,
    orderReference: resolveSupplierOrderReference(po.order),
    total: lineItems.reduce((acc, li) => acc + li.lineTotal, 0),
    subtotal: lineItems.reduce((acc, li) => acc + li.unitPrice * li.quantity, 0),
    taxAmount: lineItems.reduce((acc, li) => acc + li.tax, 0),
    itemCount: lineItems.length,
    approvedAt: po.approvedAt ? po.approvedAt.toISOString() : null,
    approvedBy: po.approvedBy ? "Buildohub" : null,
    notes: po.notes,
    createdAt: po.createdAt.toISOString(),
    lineItems,
    // Same-origin supplier-portal route (NOT apps/web's builder route) — a
    // supplier session can never satisfy the builder app's builderId
    // ownership check, and the two apps are separate domains, so pointing
    // here at a relative /api/builder/... path 404'd. See
    // app/api/supplier/purchase-orders/[id]/export/route.ts's doc comment.
    exportUrl: `/api/supplier/purchase-orders/${po.id}/export`,
  };
}

// Supplier-side acknowledgement: confirms receipt without needing anything outside the app.
export async function acknowledgeSupplierPurchaseOrder(id: string, email: string) {
  const { user, supplierProfile } = await ensureSupplierContext(email);

  const po = await prisma.purchaseOrder.findFirst({
    where: { id, supplierId: supplierProfile.id },
  });

  if (!po) {
    throw new Error("Purchase order not found");
  }

  if (po.status !== "ISSUED") {
    throw new Error("Only issued purchase orders can be acknowledged");
  }

  const updated = await prisma.purchaseOrder.update({
    where: { id },
    data: { status: "ACKNOWLEDGED" },
  });

  await prisma.auditLog.create({
    data: {
      actorId: user.id,
      action: "PURCHASE_ORDER_ACKNOWLEDGED",
      entityType: "PurchaseOrder",
      entityId: po.id,
      metadata: { poNumber: po.poNumber, orderId: po.orderId },
    },
  });

  return updated;
}
