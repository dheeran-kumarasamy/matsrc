import Link from "next/link";
import { notFound } from "next/navigation";
import { builderApiGet, ApiError } from "@/lib/api";
import { getSupplierDisplayName } from "@/lib/supplier-display";

import OrderTimeline from "@/components/orders/OrderTimeline";
import OrderStatusBadge from "@/components/orders/OrderStatusBadge";
import SupplierSocialProof from "@/components/products/SupplierSocialProof";
import OrderRatingForm from "@/components/orders/OrderRatingForm";
import GeneratePoButton from "@/components/orders/GeneratePoButton";
import OrderSiteAssignment from "@/components/orders/OrderSiteAssignment";
import { BuyerQuotationSelector } from "@/components/orders/BuyerQuotationSelector";
import { resolveBuyerPoDocumentNumber } from "@/lib/purchase-order-utils";
import ConfirmDeliveryCard from "@/components/orders/ConfirmDeliveryCard";
import CancelEnquiryButton from "@/components/orders/CancelEnquiryButton";
import { resolveCancellationActorFromTracking } from "@/lib/order-cancellation";


type OrderDetail = {
  id: string;
  // Meaningful Enquiry ID (e.g. "ABC-SITE01-000123") — see
  // packages/db/lib/enquiry-id.ts. Falls back to `id` for pre-migration
  // orders (see the API route's `enquiryId ?? id` fallback).
  enquiryId: string;
  status: "PLACED" | "PROCESSING" | "DISPATCHED" | "OUT_FOR_DELIVERY" | "DELIVERED" | "CANCELLED";
  // Admin-Confirmed Freight / Buyer Final Confirmation / Payment-Gated
  // Dispatch — the buyer-facing confirmation state, derived server-side
  // from `status` + the order's SupplierInvoice review state (NEVER
  // persisted — see packages/db/lib/order-buyer-confirmation.ts). Prefer
  // this over the raw `status` above for any buyer-facing "is this order
  // confirmed yet" display — `status` itself keeps its existing meaning
  // (unaffected by this feature) for anything that isn't purely display.
  confirmationState?: "NOT_YET_CONFIRMED" | "AWAITING_FINAL_CONFIRMATION" | "CONFIRMED" | "CANCELLED";
  confirmationStateLabel?: string;
  paymentStatus: "PENDING" | "PENDING_VERIFICATION" | "PAID" | "FAILED" | "REFUNDED";
  canCancel?: boolean;
  cancelBlockedReason?: string | null;
  cancellationActor?: "BUILDER" | "SUPPLIER" | "UNKNOWN" | null;
  paymentLinkAvailable: boolean;
  paymentLink: string;
  supplierId: string | null;
  primaryListingId: string | null;
  supplierName: string;
  total: number;
  totalLabel: string;
  deliveryDate: string;
  quoteAccepted?: boolean;
  isAggregated?: boolean;
  aggregationPoolId?: string | null;
  poolLocked?: boolean;
  priceBeforeAggregation?: number | null;
  priceAfterAggregation?: number | null;
  purchaseOrder?: { id: string; poNumber: string; status: string; version: number } | null;
  // `totalAmount` is the FINAL, freight/other-charges/discount/rounding-
  // inclusive figure frozen by InvoicesService.generate() at invoice-
  // generation time (see apps/api/src/admin/invoices/invoices.service.ts
  // and this page's own "Total" block below) — only present once an Admin
  // has confirmed the Supplier Invoice's freight/other charges AND
  // generated the buyer invoice. `total` above (from
  // Order.finalPayableAmount/totalAmount) remains the pre-invoice estimate
  // and is never itself mutated by invoice generation.
  invoice?: { id: string; invoiceNumber: string; totalAmount: number } | null;
  gstInclusive?: boolean;
  subtotalBeforeTax?: number | null;
  itemsSubtotal?: number;
  freightChargeAmount?: number;
  otherChargesAmount?: number;
  discountAmount?: number;
  roundingAdjustment?: number;
  taxableValue?: number;
  hasAdjustments?: boolean;
  taxAmount?: number | null;
  cgstAmount?: number | null;
  sgstAmount?: number | null;
  igstAmount?: number | null;
  // The Order's own already-authoritative business number
  // ("OD/YYMM/SSSSS") — the same number the downloaded buyer-facing PO PDF
  // displays/names its file after. See
  // lib/purchase-order-utils.ts's resolveBuyerPoDocumentNumber.
  orderNumber?: string | null;
  siteId?: string | null;
  siteName?: string;

  items: Array<{

    id: string;
    productId: string;
    name: string;
    quantity: number;
    unit: string;
    unitPrice: number;
  }>;
  tracking: Array<{
    id: string;
    status: string;
    label: string;
    recordedAt: string;
  }>;
};

export default async function OrderDetailPage({ params }: { params: { id: string } }) {
  let order: OrderDetail | null = null;
  let loadError = false;

  try {
    order = await builderApiGet<OrderDetail>(`/orders/${params.id}`);
  } catch (error) {
    // Only a genuine 404 from the API (order doesn't exist / doesn't belong
    // to this builder) should render Next's not-found page. Any other
    // failure (auth/session timing, transient 5xx, network blip) should show
    // a retryable error state instead of a permanent-looking 404 — this was
    // the root cause of "clicking enquiry button shows 404 page" even for
    // orders that do exist.
    if (error instanceof ApiError && error.status === 404) {
      notFound();
    }
    loadError = true;
  }

  if (loadError) {
    return (
      <div className="posh-body mx-auto max-w-4xl">
        <div className="posh-card space-y-3 p-10 text-center">
          <p className="posh-card-title">Could not load this order right now.</p>
          <p className="posh-muted text-sm">Please try again in a moment.</p>
          <Link href={`/orders/${params.id}`} className="posh-btn inline-block">
            Retry
          </Link>
        </div>
      </div>
    );
  }

  if (!order) {
    notFound();
  }


  return (
    <div className="posh-body mx-auto max-w-4xl space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="posh-eyebrow">My Orders</p>
          <h1 className="posh-page-title mt-2">Order #{order.enquiryId}</h1>
          <p className="posh-subtitle mt-2">
            {getSupplierDisplayName(order.supplierName, order.supplierId)} · Delivery: {order.deliveryDate}
          </p>
          {/* Site the order is for — see components/orders/OrderSiteAssignment.tsx.
              Rendering this here matches the @modal overlay variant
              (components/orders/OrderDetailOverlay.tsx), which already shows it. */}
          <div className="mt-2">
            <OrderSiteAssignment orderId={order.id} siteId={order.siteId} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {/* Admin-Confirmed Freight / Buyer Final Confirmation / Payment-
              Gated Dispatch — the buyer-facing badge shows the derived
              confirmationStateLabel (e.g. "Awaiting Final Confirmation")
              once past PLACED, rather than the raw internal status, which
              would otherwise read "Processing" even before an Admin has
              confirmed freight/other charges. Falls back to the plain
              status badge for any older client response that hasn't been
              updated to include confirmationState yet. */}
          {order.confirmationState && order.confirmationState !== "NOT_YET_CONFIRMED" && order.confirmationState !== "CANCELLED" ? (
            <span className="posh-status">{order.confirmationStateLabel}</span>
          ) : (
            <OrderStatusBadge status={order.status} />
          )}
          {order.isAggregated ? <span className="posh-status">Group Order</span> : null}
          {order.paymentLinkAvailable ? (
            <Link href={order.paymentLink} className="posh-btn">
              Open payment link
            </Link>
          ) : null}
        </div>
      </header>

      {order.confirmationState === "AWAITING_FINAL_CONFIRMATION" ? (
        <div
          className="rounded-2xl border px-4 py-3 text-sm font-medium"
          style={{ borderColor: "var(--posh-border)", background: "rgba(var(--posh-wash-rgb),0.04)", color: "var(--posh-fg-muted)" }}
        >
          The supplier has accepted your enquiry. Our team is now reviewing the final freight/other charges — you'll be
          able to pay once this is confirmed.
          {order.paymentLinkAvailable
            ? "The supplier has confirmed your enquiry. You can now proceed with payment using the payment link."
            : "The supplier has accepted your enquiry. Our team is now reviewing the final freight/other charges — you'll be able to pay once this is confirmed."}
        </div>
      ) : order.confirmationState === "CONFIRMED" ? (
        <div
          className="rounded-2xl border px-4 py-3 text-sm font-medium"
          style={{ borderColor: "var(--posh-border)", background: "rgba(var(--posh-wash-rgb),0.04)", color: "var(--posh-fg-muted)" }}
        >
          Your order is confirmed, including final freight/other charges. WhatsApp and in-app updates will continue as
          the order moves forward.
        </div>
      ) : null}

      {order.status === "PROCESSING" && order.primaryListingId && order.supplierId ? (
        <SupplierSocialProof
          listingId={order.primaryListingId}
          supplierId={order.supplierId}
          acceptedContext
        />
      ) : null}

      {order.status === "DISPATCHED" ? (
        <ConfirmDeliveryCard
          orderId={order.id}
          orderNumber={order.orderNumber || order.enquiryId}
          buyerName={order.siteName || undefined}
        />
      ) : null}

      {order.status === "DELIVERED" ? (
        <div
          className="rounded-2xl border p-4 text-sm font-medium flex flex-wrap items-center justify-between gap-3"
          style={{ borderColor: "var(--posh-border)", background: "rgba(var(--posh-wash-rgb),0.06)", color: "var(--posh-fg)" }}
        >
          <div>
            <p className="font-bold text-emerald-700 dark:text-emerald-400">Order Completed & Delivered</p>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
              {order.invoice
                ? `Official Form GST INV-01 Tax Invoice (${order.invoice.invoiceNumber}) is available.`
                : "Your order has been completed. The Tax Invoice is being prepared."}
            </p>
          </div>
          {order.invoice ? (
            <div className="flex items-center gap-2">
              <Link href={`/orders/${order.id}/invoice`} className="posh-btn-ghost text-xs">
                View Tax Invoice
              </Link>
              <a
                href={`/api/builder/orders/${order.id}/invoice/pdf`}
                target="_blank"
                rel="noreferrer"
                className="posh-btn text-xs"
              >
                Download PDF
              </a>
            </div>
          ) : null}
        </div>
      ) : null}

      {order.status === "CANCELLED" ? (
        <div
          className="rounded-2xl border px-4 py-3 text-sm font-bold"
          style={{ borderColor: "var(--posh-primary)", background: "var(--posh-bg-card)", color: "var(--posh-fg)" }}
        >
          {(order.cancellationActor ?? resolveCancellationActorFromTracking(order.tracking)) === "BUILDER"
            ? "You cancelled this enquiry and stopped further processing. You can review the details and place a fresh enquiry if needed."
            : (order.cancellationActor ?? resolveCancellationActorFromTracking(order.tracking)) === "ADMIN"
            ? "This order was cancelled by Buildohub Admin. Please review the status details or contact support if you have questions."
            : "Supplier declined this enquiry. You can review the details and place a fresh order if needed."}
        </div>
      ) : null}

      {order.status !== "CANCELLED" ? (
        <BuyerQuotationSelector orderId={order.id} />
      ) : null}

      {/* Digital Purchase Order — additive layer on top of existing enquiry/order tracking */}

      {order.quoteAccepted ? (
        <div className="posh-card space-y-3 p-6">
          <h2 className="posh-card-title">Purchase Order</h2>
          {order.purchaseOrder ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm font-semibold" style={{ color: "var(--posh-fg-muted)" }}>
                {resolveBuyerPoDocumentNumber({ orderNumber: order.orderNumber, poNumber: order.purchaseOrder.poNumber })}
                {order.purchaseOrder.version > 1 ? ` (v${order.purchaseOrder.version})` : ""} ·{" "}
                <span className="font-bold" style={{ color: "var(--posh-fg)" }}>{order.purchaseOrder.status}</span>
              </p>
              <Link href={`/purchase-orders/${order.purchaseOrder.id}`} className="posh-btn-ghost">
                View Purchase Order
              </Link>
            </div>
          ) : (
            <GeneratePoButton orderId={order.id} />
          )}
        </div>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[1.5fr_0.9fr]">
        <section className="posh-card space-y-4 p-6">
          <div>
            <h2 className="posh-card-title">Enquiry items</h2>
            <p className="posh-subtitle mt-1">This order starts as a supplier enquiry and becomes payable after supplier confirmation.</p>
          </div>
          <div className="divide-y divide-[color:var(--posh-border)] rounded-xl border" style={{ borderColor: "var(--posh-border)" }}>
            {order.items.map((item) => (
              <div key={item.id} className="flex items-center justify-between px-4 py-3 text-sm">
                <div>
                  <p className="font-bold" style={{ color: "var(--posh-fg)" }}>{item.name}</p>
                  <p className="posh-label mt-1">
                    {item.quantity} {item.unit} · ₹{item.unitPrice.toLocaleString("en-IN")}/unit
                  </p>
                </div>
                <p className="font-bold" style={{ color: "var(--posh-fg)" }}>₹{(item.quantity * item.unitPrice).toLocaleString("en-IN")}</p>
              </div>
            ))}
          </div>
          <div className="space-y-2 rounded-xl border p-4 text-sm" style={{ borderColor: "var(--posh-border)", background: "rgba(var(--posh-wash-rgb),0.04)" }}>
            <div className="flex items-center justify-between">
              <span className="posh-label">Items Subtotal</span>
              <span className="font-semibold" style={{ color: "var(--posh-fg)" }}>
                ₹{(order.itemsSubtotal ?? order.items.reduce((s, i) => s + i.quantity * i.unitPrice, 0)).toLocaleString("en-IN")}
              </span>
            </div>

            {order.freightChargeAmount ? (
              <div className="flex items-center justify-between text-xs">
                <span className="posh-label">Freight Charges (excl. GST)</span>
                <span className="font-medium" style={{ color: "var(--posh-fg)" }}>
                  ₹{order.freightChargeAmount.toLocaleString("en-IN")}
                </span>
              </div>
            ) : null}

            {order.otherChargesAmount ? (
              <div className="flex items-center justify-between text-xs">
                <span className="posh-label">Other Charges (excl. GST)</span>
                <span className="font-medium" style={{ color: "var(--posh-fg)" }}>
                  ₹{order.otherChargesAmount.toLocaleString("en-IN")}
                </span>
              </div>
            ) : null}

            {order.discountAmount ? (
              <div className="flex items-center justify-between text-xs">
                <span className="posh-label">Discount</span>
                <span className="font-medium text-emerald-600">
                  -₹{order.discountAmount.toLocaleString("en-IN")}
                </span>
              </div>
            ) : null}

            {order.hasAdjustments && order.taxableValue ? (
              <div className="flex items-center justify-between border-t pt-1.5 text-xs font-semibold" style={{ borderColor: "var(--posh-border)" }}>
                <span className="posh-label">Total Taxable Value</span>
                <span style={{ color: "var(--posh-fg)" }}>₹{order.taxableValue.toLocaleString("en-IN")}</span>
              </div>
            ) : null}

            {order.taxAmount !== null && order.taxAmount !== undefined ? (
              order.cgstAmount !== null && order.cgstAmount !== undefined && order.sgstAmount !== null && order.sgstAmount !== undefined ? (
                <>
                  <div className="flex items-center justify-between text-xs">
                    <span className="posh-label">CGST (9%)</span>
                    <span className="font-medium" style={{ color: "var(--posh-fg)" }}>
                      ₹{order.cgstAmount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="posh-label">SGST (9%)</span>
                    <span className="font-medium" style={{ color: "var(--posh-fg)" }}>
                      ₹{order.sgstAmount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                  </div>
                </>
              ) : order.igstAmount !== null && order.igstAmount !== undefined ? (
                <div className="flex items-center justify-between text-xs">
                  <span className="posh-label">IGST (18%)</span>
                  <span className="font-medium" style={{ color: "var(--posh-fg)" }}>
                    ₹{order.igstAmount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                </div>
              ) : (
                <div className="flex items-center justify-between text-xs">
                  <span className="posh-label">Total GST (18%)</span>
                  <span className="font-medium" style={{ color: "var(--posh-fg)" }}>
                    ₹{order.taxAmount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                </div>
              )
            ) : null}

            {order.roundingAdjustment ? (
              <div className="flex items-center justify-between text-xs">
                <span className="posh-label">Rounding</span>
                <span className="font-medium" style={{ color: "var(--posh-fg)" }}>
                  {order.roundingAdjustment > 0 ? "+" : "-"}₹{Math.abs(order.roundingAdjustment).toLocaleString("en-IN")}
                </span>
              </div>
            ) : null}

            <div
              className="flex items-center justify-between border-t pt-2"
              style={{ borderColor: "var(--posh-border)" }}
            >
              {/* Once an Admin has generated the buyer invoice, its own
                  totalAmount (which reflects any freight/other charges/
                  discount/rounding confirmed on the Supplier Invoice) is the
                  FINAL payable figure and is shown here instead of the
                  earlier, pre-invoice `order.total` estimate. */}
              <span className="font-bold" style={{ color: "var(--posh-fg)" }}>
                {order.invoice ? "Grand Total (Invoiced)" : "Total Amount"}
              </span>
              <span className="text-base font-bold" style={{ color: "var(--posh-fg)" }}>
                ₹{(order.invoice ? order.invoice.totalAmount : order.total).toLocaleString("en-IN")}
              </span>
            </div>
          </div>
        </section>

        <aside className="space-y-4">
          <div className="posh-card p-6">
            <h2 className="posh-card-title">Status timeline</h2>
            <div className="mt-4">
              {/* S12 Phase 1: renders this Order's own real OrderTracking
                  events (never sibling Orders' — order.tracking is scoped
                  server-side to this order's id only). */}
              <OrderTimeline
                status={order.status}
                tracking={order.tracking}
                isAggregated={order.isAggregated}
                poolLocked={order.poolLocked}
              />
            </div>
          </div>

          <div className="posh-card space-y-3 p-6">
            <h2 className="posh-card-title">Payment</h2>
            <p className="posh-subtitle">
              {order.status === "CANCELLED"
                ? (order.cancellationActor ?? resolveCancellationActorFromTracking(order.tracking)) === "BUILDER"
                  ? "This enquiry was cancelled by you, so payment is not available."
                  : (order.cancellationActor ?? resolveCancellationActorFromTracking(order.tracking)) === "ADMIN"
                  ? "This order was cancelled by Buildohub Admin, so payment is not available."
                  : "This enquiry was declined, so payment is not available."
                : order.status === "PLACED"
                ? "Waiting for supplier confirmation before payment becomes available."
                : order.paymentLinkAvailable
                ? "Supplier has confirmed this enquiry. The payment link is now enabled."
                : "Supplier has confirmed this enquiry."}
            </p>
            <div
              className="rounded-xl border px-4 py-3 text-sm font-medium"
              style={{ borderColor: "var(--posh-border)", background: "rgba(var(--posh-wash-rgb),0.04)", color: "var(--posh-fg-muted)" }}
            >
              Payment status: <span className="font-bold" style={{ color: "var(--posh-fg)" }}>{order.paymentStatus}</span>
            </div>
            {order.paymentLinkAvailable ? (
              <Link href={order.paymentLink} className="posh-btn block text-center">
                Open payment link
              </Link>
            ) : null}
          </div>

          <div className="posh-card space-y-3 p-6">
            <h2 className="posh-card-title">RFQ</h2>
            <p className="posh-subtitle">Download this enquiry as a Request for Quotation PDF.</p>
            <a
              href={`/api/builder/orders/${order.id}/rfq-pdf`}
              target="_blank"
              rel="noreferrer"
              className="posh-btn block text-center"
            >
              Download RFQ PDF
            </a>
          </div>

          {order.invoice ? (
            <div className="posh-card space-y-3 p-6">
              <h2 className="posh-card-title">Invoice &amp; Site Documents</h2>
              <p className="posh-subtitle">{order.invoice.invoiceNumber}</p>
              <div className="flex gap-2">
                <Link href={`/orders/${order.id}/invoice`} className="posh-btn-ghost flex-1 text-center">
                  View Invoice
                </Link>
                <a
                  href={`/api/builder/orders/${order.id}/invoice/pdf`}
                  target="_blank"
                  rel="noreferrer"
                  className="posh-btn flex-1 text-center"
                >
                  Download Invoice
                </a>
              </div>
            </div>
          ) : null}

          {order.status === "DELIVERED" ? <OrderRatingForm orderId={order.id} /> : null}

          <CancelEnquiryButton
            orderId={order.id}
            enquiryId={order.enquiryId}
            status={order.status}
            canCancel={Boolean(order.canCancel)}
            cancelBlockedReason={order.cancelBlockedReason ?? null}
          />
        </aside>
      </div>
    </div>
  );
}
