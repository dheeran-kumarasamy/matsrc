import { notFound } from "next/navigation";
import { builderApiGet } from "@/lib/api";
import PurchaseOrderApprovalCard from "@/components/orders/PurchaseOrderApprovalCard";
import ProfileNavOptions from "@/components/profile/ProfileNavOptions";
import { isPoApprovalOtpRequired } from "@/lib/po-approval-config";

type PurchaseOrderDetail = {
  id: string;
  poNumber: string;
  // The underlying Order's own already-authoritative business number
  // ("OD/YYMM/SSSSS") — the same number the downloaded buyer-facing PDF
  // displays/names its file after. See
  // lib/purchase-order-utils.ts's resolveBuyerPoDocumentNumber.
  orderNumber?: string | null;
  status: "DRAFT" | "ISSUED" | "ACKNOWLEDGED" | "FULFILLED";
  version: number;
  notes: string | null;
  approvedAt: string | null;
  approvedBy: string | null;
  orderId: string;
  // Underlying Order.status — used to gate the "Cancel Order" action so it
  // is only ever offered while the order is still in a builder-cancellable
  // state (see lib/order-cancellation.ts's isBuilderCancellableOrderStatus).
  orderStatus: "PLACED" | "PROCESSING" | "DISPATCHED" | "OUT_FOR_DELIVERY" | "DELIVERED" | "CANCELLED" | null;
  // The order's tagged construction Site (nullable) — carried forward as a
  // convenience into a fresh /sourcing session when the builder starts a new
  // enquiry from this PO screen (see PurchaseOrderApprovalCard.tsx).
  orderSiteId?: string | null;
  supplier: { id: string; companyName: string };
  builder: { id: string; name: string; email: string };
  lineItems: Array<{
    id: string;
    productId: string;
    productName: string;
    unit: string;
    quantity: number;
    unitPrice: number;
    tax: number;
    // The GST rate (percentage) used to compute `tax` above — null only
    // for pre-migration line items created before this column existed
    // (see PurchaseOrderLineItem's doc comment in schema.prisma).
    taxRatePercent: number | null;
    deliveryDate: string | null;
    fulfilledQuantity: number;
    lineTotal: number;
  }>;
  // Explicit subtotal/GST breakdown — mirrors the Invoice's own
  // subtotal/taxAmount so PurchaseOrderApprovalCard can show the same
  // "Subtotal + GST = Total" structure instead of folding tax silently
  // into a single Total figure.
  subtotal?: number;
  taxAmount?: number;
  total: number;
  exportUrl: string;
};

export default async function PurchaseOrderDetailPage({ params }: { params: { id: string } }) {
  let po: PurchaseOrderDetail | null = null;

  try {
    po = await builderApiGet<PurchaseOrderDetail>(`/purchase-orders/${params.id}`);
  } catch {
    po = null;
  }

  if (!po) {
    notFound();
  }

  return (
    <div className="posh-body mx-auto max-w-4xl space-y-4">
      <ProfileNavOptions />
      <p className="posh-eyebrow">Purchase Orders</p>
      <PurchaseOrderApprovalCard po={po} requireOtp={isPoApprovalOtpRequired()} />
    </div>
  );
}
