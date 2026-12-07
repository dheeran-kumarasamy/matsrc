"use client";

// Overlay ("quick view") rendering of a single order's detail — mirrors
// app/(builder)/orders/[id]/page.tsx but renders inside a Dialog so the
// builder never leaves the page underneath (spec 5A single-page overlay
// pattern). Rendered via the intercepting route
// app/(builder)/@modal/(.)orders/[id]/page.tsx.

import { useRouter, usePathname } from "next/navigation";
import Link from "next/link";
import { useEffect, useState } from "react";

import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import OrderTimeline from "@/components/orders/OrderTimeline";
import OrderStatusBadge from "@/components/orders/OrderStatusBadge";
import SupplierSocialProof from "@/components/products/SupplierSocialProof";
import OrderRatingForm from "@/components/orders/OrderRatingForm";
import GeneratePoButton from "@/components/orders/GeneratePoButton";
import OrderSiteAssignment from "@/components/orders/OrderSiteAssignment";
import { resolveBuyerPoDocumentNumber } from "@/lib/purchase-order-utils";
import ConfirmDeliveryCard from "@/components/orders/ConfirmDeliveryCard";
import CancelEnquiryButton from "@/components/orders/CancelEnquiryButton";
import { resolveCancellationActorFromTracking } from "@/lib/order-cancellation";


export type OverlayOrderDetail = {
  id: string;
  // Meaningful Enquiry ID (e.g. "ABC-SITE01-000123") — see
  // packages/db/lib/enquiry-id.ts. Falls back to `id` for pre-migration
  // orders (see the API route's `enquiryId ?? id` fallback).
  enquiryId: string;
  status: "PLACED" | "PROCESSING" | "DISPATCHED" | "OUT_FOR_DELIVERY" | "DELIVERED" | "CANCELLED";
  // Admin-Confirmed Freight / Buyer Final Confirmation / Payment-Gated
  // Dispatch — see apps/web/app/(builder)/orders/[id]/page.tsx's identical
  // field for the full rationale.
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
  // Final, freight/other-charges/discount/rounding-inclusive total frozen
  // by InvoicesService.generate() — only present once an Admin has
  // confirmed the Supplier Invoice's freight/other charges AND generated
  // the buyer invoice. `total` above (from
  // Order.finalPayableAmount/totalAmount) remains the pre-invoice estimate
  // and is never itself mutated by invoice generation. See
  // apps/web/app/(builder)/orders/[id]/page.tsx's identical field for the
  // full rationale — this overlay mirrors that page's rendering.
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

type Props = {

  order: OverlayOrderDetail;
};

// Shown instead of the overlay when the order detail fetch fails for a
// non-404 reason (transient auth/session timing, 5xx, network blip) so the
// builder sees a retryable error rather than a permanent-looking 404 page.
export function OrderDetailErrorOverlay({ orderId }: { orderId: string }) {
  const router = useRouter();
  const pathname = usePathname();

  // BUG FIX (dual page opening / linked closure): see OrderDetailOverlay below.
  if (pathname !== `/orders/${orderId}`) {
    return null;
  }

  function handleOpenChange(open: boolean) {

    if (!open) {
      router.back();
    }
  }

  return (
    <Dialog defaultOpen onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Order</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 p-5 text-center">
          <p className="text-sm font-semibold text-slate-700">Could not load this order right now.</p>
          <p className="text-sm text-slate-500">Please try again in a moment.</p>
          <Link
            href={`/orders/${orderId}`}
            className="posh-btn-solid inline-block rounded-lg px-4 py-2 text-sm font-semibold"
          >
            Retry
          </Link>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default function OrderDetailOverlay({ order }: Props) {
  const router = useRouter();
  const pathname = usePathname();

  // BUG FIX (dual page opening / linked closure): the @modal parallel slot
  // does not reset itself on client-side navigations to unrelated routes
  // (only on hard navigations), so this overlay could stay mounted on top
  // of a different page after the user navigated away, and its
  // router.back() close would then pop history past that page. Guard on
  // the live pathname so this overlay self-closes as soon as the URL no
  // longer matches this order's detail route.
  if (pathname !== `/orders/${order.id}`) {
    return null;
  }

  function handleOpenChange(open: boolean) {

    if (!open) {
      // Overlay close = go back to whatever page never unmounted underneath.
      router.back();
    }
  }

  return (
    <Dialog defaultOpen onOpenChange={handleOpenChange}>
      <DialogContent className="p-0 sm:max-w-4xl">
        {/* C19 fix: DialogContent's Close button (components/ui/dialog.tsx)
            is `absolute right-4 top-4`, floating on top of whatever this
            header renders — it was never given its own reserved layout
            area. On an order with a status badge, a "Group Order" pill,
            and/or an "Open payment link" button (i.e. most real orders),
            that right-aligned button row filled the same top-right corner
            the X sits in, so the X visually overlapped the order status /
            payment-link text and, on narrow viewports, could sit on top of
            it entirely. Reserving `pr-12` (wider than the close button's
            own ~32px box + its `right-4`/`top-4` offset) on this header
            keeps every header element — title, dates, status badge,
            payment-link button — inside a lane that structurally never
            reaches the close button's corner, at every breakpoint; it does
            not touch the scrollable content area below, which was already
            a separate, independently-scrolling block. */}
        <DialogHeader className="pr-12">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-xs uppercase tracking-[0.2em] text-slate-400">My Orders</p>
              <DialogTitle>Order #{order.enquiryId}</DialogTitle>
              <p className="mt-1 text-sm text-slate-500">
                {order.supplierName} · Delivery: {order.deliveryDate}
              </p>
              <div className="mt-2">
                <OrderSiteAssignment orderId={order.id} siteId={order.siteId} />
              </div>

            </div>
            <div className="flex flex-wrap items-center gap-3">
              {/* Admin-Confirmed Freight / Buyer Final Confirmation /
                  Payment-Gated Dispatch — see the full-page order detail's
                  identical badge logic for the full rationale. */}
              {order.confirmationState && order.confirmationState !== "NOT_YET_CONFIRMED" && order.confirmationState !== "CANCELLED" ? (
                <span className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-semibold text-slate-700">
                  {order.confirmationStateLabel}
                </span>
              ) : (
                <OrderStatusBadge status={order.status} />
              )}

              {order.isAggregated ? (
                <span className="rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">
                  Group Order
                </span>
              ) : null}
              {order.paymentLinkAvailable ? (
                <Link
                  href={order.paymentLink}
                  className="rounded-full border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
                >
                  Open payment link
                </Link>
              ) : null}
            </div>
          </div>
        </DialogHeader>

        <div className="max-h-[70vh] space-y-5 overflow-y-auto p-5">
          {order.confirmationState === "AWAITING_FINAL_CONFIRMATION" ? (
            <div className="rounded-2xl border border-[color:var(--posh-border)] bg-[rgba(var(--posh-wash-rgb),0.04)] px-4 py-3 text-sm text-[color:var(--posh-fg)]">
              The supplier has accepted your enquiry. Our team is now reviewing the final freight/other charges —
              you'll be able to pay once this is confirmed.
              {order.paymentLinkAvailable
                ? "The supplier has confirmed your enquiry. You can now proceed with payment using the payment link."
                : "The supplier has accepted your enquiry. Our team is now reviewing the final freight/other charges — you'll be able to pay once this is confirmed."}
            </div>
          ) : order.confirmationState === "CONFIRMED" ? (
            <div className="rounded-2xl border border-[color:var(--posh-border)] bg-[rgba(var(--posh-wash-rgb),0.04)] px-4 py-3 text-sm text-[color:var(--posh-fg)]">
              Your order is confirmed, including final freight/other charges. WhatsApp and in-app updates will continue
              as the order moves forward.
            </div>
          ) : null}

          {order.status === "PROCESSING" && order.primaryListingId && order.supplierId ? (
            <SupplierSocialProof listingId={order.primaryListingId} supplierId={order.supplierId} acceptedContext />
          ) : null}

          {order.status === "DISPATCHED" ? (
            <ConfirmDeliveryCard
              orderId={order.id}
              orderNumber={order.orderNumber || order.enquiryId}
              buyerName={order.siteName || undefined}
            />
          ) : null}

          {order.status === "DELIVERED" ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4 text-sm font-medium text-slate-800">
              <div>
                <p className="font-bold text-emerald-800">Order Completed & Delivered</p>
                <p className="mt-0.5 text-xs text-slate-600">
                  {order.invoice
                    ? `Form GST INV-01 Tax Invoice (${order.invoice.invoiceNumber}) is available.`
                    : "Your order has been completed. The Tax Invoice is being prepared."}
                </p>
              </div>
              {order.invoice ? (
                <div className="flex items-center gap-2">
                  <Link href={`/orders/${order.id}/invoice`} className="posh-btn-ghost text-xs">
                    View Invoice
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
            <div className="rounded-2xl border border-rose-100 bg-rose-50 px-4 py-3 text-sm text-rose-800">
              {(order.cancellationActor ?? resolveCancellationActorFromTracking(order.tracking)) === "BUILDER"
                ? "You cancelled this enquiry and stopped further processing. You can review the details and place a fresh enquiry if needed."
                : (order.cancellationActor ?? resolveCancellationActorFromTracking(order.tracking)) === "ADMIN"
                ? "This order was cancelled by Buildohub Admin. Please review the status details or contact support if you have questions."
                : "Supplier declined this enquiry. You can review the details and place a fresh order if needed."}
            </div>
          ) : null}

          {order.quoteAccepted ? (
            <div className="panel space-y-3 p-5">
              <h2 className="text-lg font-semibold text-slate-800">Purchase Order</h2>
              {order.purchaseOrder ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-sm text-slate-600">
                    {resolveBuyerPoDocumentNumber({ orderNumber: order.orderNumber, poNumber: order.purchaseOrder.poNumber })}
                    {order.purchaseOrder.version > 1 ? ` (v${order.purchaseOrder.version})` : ""} ·{" "}
                    <span className="font-semibold">{order.purchaseOrder.status}</span>
                  </p>
                  <Link
                    href={`/purchase-orders/${order.purchaseOrder.id}`}
                    className="rounded-lg border border-[color:var(--posh-border)] bg-[rgba(var(--posh-wash-rgb),0.04)] px-4 py-2 text-xs font-semibold text-[color:var(--posh-primary)] hover:bg-[rgba(var(--posh-wash-rgb),0.08)]"
                  >
                    View Purchase Order
                  </Link>
                </div>
              ) : (
                <GeneratePoButton orderId={order.id} />
              )}
            </div>
          ) : null}

          <div className="grid gap-5 lg:grid-cols-[1.5fr_0.9fr]">
            <section className="panel space-y-4 p-5">
              <div>
                <h2 className="text-lg font-semibold text-slate-800">Enquiry items</h2>
                <p className="text-sm text-slate-500">
                  This order starts as a supplier enquiry and becomes payable after supplier confirmation.
                </p>
              </div>
              <div className="divide-y divide-slate-100 rounded-xl border border-slate-100">
                {order.items.map((item) => (
                  <div key={item.id} className="flex items-center justify-between px-4 py-3 text-sm">
                    <div>
                      <p className="font-medium text-slate-800">{item.name}</p>
                      <p className="text-xs text-slate-400">
                        {item.quantity} {item.unit} · ₹{item.unitPrice.toLocaleString("en-IN")}/unit
                      </p>
                    </div>
                    <p className="font-semibold text-slate-900">
                      ₹{(item.quantity * item.unitPrice).toLocaleString("en-IN")}
                    </p>
                  </div>
                ))}
              </div>
              <div className="space-y-2 rounded-xl bg-slate-50 p-4 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-slate-600">Items Subtotal</span>
                  <span className="font-semibold text-slate-900">
                    ₹{(order.itemsSubtotal ?? order.items.reduce((s, i) => s + i.quantity * i.unitPrice, 0)).toLocaleString("en-IN")}
                  </span>
                </div>

                {order.freightChargeAmount ? (
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-600">Freight Charges (excl. GST)</span>
                    <span className="font-medium text-slate-800">
                      ₹{order.freightChargeAmount.toLocaleString("en-IN")}
                    </span>
                  </div>
                ) : null}

                {order.otherChargesAmount ? (
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-600">Other Charges (excl. GST)</span>
                    <span className="font-medium text-slate-800">
                      ₹{order.otherChargesAmount.toLocaleString("en-IN")}
                    </span>
                  </div>
                ) : null}

                {order.discountAmount ? (
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-600">Discount</span>
                    <span className="font-medium text-emerald-600">
                      -₹{order.discountAmount.toLocaleString("en-IN")}
                    </span>
                  </div>
                ) : null}

                {order.hasAdjustments && order.taxableValue ? (
                  <div className="flex items-center justify-between border-t border-slate-200 pt-1.5 text-xs font-semibold">
                    <span className="text-slate-700">Total Taxable Value</span>
                    <span className="text-slate-900">₹{order.taxableValue.toLocaleString("en-IN")}</span>
                  </div>
                ) : null}

                {order.taxAmount !== null && order.taxAmount !== undefined ? (
                  order.cgstAmount !== null && order.cgstAmount !== undefined && order.sgstAmount !== null && order.sgstAmount !== undefined ? (
                    <>
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-600">CGST (9%)</span>
                        <span className="font-medium text-slate-800">
                          ₹{order.cgstAmount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-600">SGST (9%)</span>
                        <span className="font-medium text-slate-800">
                          ₹{order.sgstAmount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </span>
                      </div>
                    </>
                  ) : order.igstAmount !== null && order.igstAmount !== undefined ? (
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-600">IGST (18%)</span>
                      <span className="font-medium text-slate-800">
                        ₹{order.igstAmount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </span>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-600">Total GST (18%)</span>
                      <span className="font-medium text-slate-800">
                        ₹{order.taxAmount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </span>
                    </div>
                  )
                ) : null}

                {order.roundingAdjustment ? (
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-600">Rounding</span>
                    <span className="font-medium text-slate-800">
                      {order.roundingAdjustment > 0 ? "+" : "-"}₹{Math.abs(order.roundingAdjustment).toLocaleString("en-IN")}
                    </span>
                  </div>
                ) : null}

                <div className="flex items-center justify-between border-t border-slate-200 pt-2">
                  <span className="font-bold text-slate-800">
                    {order.invoice ? "Grand Total (Invoiced)" : "Total Amount"}
                  </span>
                  <span className="font-bold text-slate-900">
                    ₹{(order.invoice ? order.invoice.totalAmount : order.total).toLocaleString("en-IN")}
                  </span>
                </div>
              </div>
            </section>

            <aside className="space-y-4">
              <div className="panel p-5">
                <h2 className="text-lg font-semibold text-slate-800">Status timeline</h2>
                <div className="mt-4">
                  {/* S12 Phase 1: renders this Order's own real OrderTracking
                      events (never sibling Orders' — order.tracking is
                      scoped server-side to this order's id only). */}
                  <OrderTimeline
                    status={order.status}
                    tracking={order.tracking}
                    isAggregated={order.isAggregated}
                    poolLocked={order.poolLocked}
                  />
                </div>
              </div>

              <div className="panel space-y-3 p-5">
                <h2 className="text-lg font-semibold text-slate-800">Payment</h2>
                <p className="text-sm text-slate-500">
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
                <div className="rounded-xl border border-slate-100 bg-slate-50 px-4 py-3 text-sm text-slate-600">
                  Payment status: <span className="font-semibold text-slate-900">{order.paymentStatus}</span>
                </div>
                {order.paymentLinkAvailable ? (
                  <Link
                    href={order.paymentLink}
                    className="posh-btn-solid block rounded-lg px-4 py-3 text-center text-sm font-semibold"
                  >
                    Open payment link
                  </Link>
                ) : null}
              </div>

              {order.invoice ? (
                <div className="panel space-y-3 p-5">
                  <h2 className="text-lg font-semibold text-slate-800">Tax Invoice</h2>
                  <p className="text-sm text-slate-500">{order.invoice.invoiceNumber}</p>
                  <div className="flex gap-2">
                    <Link
                      href={`/orders/${order.id}/invoice`}
                      className="posh-btn-ghost flex-1 text-center text-xs"
                    >
                      View Invoice
                    </Link>
                    <a
                      href={`/api/builder/orders/${order.id}/invoice/pdf`}
                      target="_blank"
                      rel="noreferrer"
                      className="posh-btn flex-1 text-center text-xs"
                    >
                      Download PDF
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
      </DialogContent>
    </Dialog>
  );
}
