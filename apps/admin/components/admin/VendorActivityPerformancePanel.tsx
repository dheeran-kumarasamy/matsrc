"use client";

import Link from "next/link";
import { useMemo, useState } from "react";

export type VendorPeriodMetrics = {
  periodStart: string | null;
  listingsCreated: number;
  rfqsReceived: number;
  quotesSubmitted: number;
  quoteResponseRate: number | null;
  ordersWon: number;
  ordersServed: number;
  ordersInProgress: number;
  ordersDeclined: number;
  fulfillmentRate: number | null;
  orderValueServed: number;
  totalPaidToSupplier: number;
  avgBuyerRating: number | null;
  buyerRatingCount: number;
  avgAdminRating: number | null;
  adminRatingCount: number;
  avgResponseMinutes: number | null;
};

export type VendorActivityListing = {
  id: string;
  name: string;
  category: string;
  brand: string | null;
  grade: string | null;
  unit: string;
  basePrice: number;
  stock: number;
  isActive: boolean;
  isOrderable: boolean;
  priceUpdatesCount: number;
  createdAt: string;
  updatedAt: string;
};

export type VendorActivityOrder = {
  id: string;
  enquiryId: string;
  orderNumber: string | null;
  status: string;
  paymentStatus: string;
  supplierOutcome:
    | "SERVED"
    | "IN_PROGRESS"
    | "PENDING_RFQ"
    | "QUOTED"
    | "DECLINED"
    | "NOT_SELECTED"
    | "CANCELLED";
  itemsCount: number;
  itemsSummary: string;
  quoteCount: number;
  latestQuotedAt: string | null;
  declineReason: string | null;
  supplierValue: number;
  purchaseOrder: { id: string; poNumber: string; status: string } | null;
  supplierInvoice: {
    id: string;
    status: string;
    supplierInvoiceNumber: string | null;
    supplierConfirmedTotalAmount: number | null;
    confirmedTotalAmount: number | null;
    paidAmount: number;
  } | null;
  buyerRating: {
    deliveryRating: number;
    qualityRating: number;
    overall: number;
  } | null;
  deliveryDate: string | null;
  createdAt: string;
};

export type VendorTimelineEvent = {
  id: string;
  type:
    | "VENDOR_JOINED"
    | "VENDOR_KYC_UPDATED"
    | "LISTING_CREATED"
    | "QUOTE_SUBMITTED"
    | "RFQ_DECLINED"
    | "PO_ISSUED"
    | "SUPPLIER_INVOICE_UPLOADED"
    | "SUPPLIER_INVOICE_CONFIRMED"
    | "SUPPLIER_PAYMENT_RECORDED"
    | "BUYER_RATING_RECEIVED"
    | "ADMIN_REVIEW_RECEIVED";
  title: string;
  detail: string | null;
  timestamp: string;
  orderId: string | null;
  supplierInvoiceId: string | null;
};

export type VendorActivityResponse = {
  vendorId: string;
  supplierProfileId: string | null;
  companyName: string | null;
  kycStatus: string;
  joinedAt: string;
  asOf: string;
  performance: {
    last30Days: VendorPeriodMetrics;
    last365Days: VendorPeriodMetrics;
    inception: VendorPeriodMetrics;
  };
  listingsSummary: {
    total: number;
    active: number;
    inactive: number;
  };
  listings: VendorActivityListing[];
  ordersTotalCount: number;
  orders: VendorActivityOrder[];
  timeline: VendorTimelineEvent[];
};

type Props = {
  activity: VendorActivityResponse | null;
};

function formatCurrency(value: number): string {
  return `₹${Math.round(value).toLocaleString("en-IN")}`;
}

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleDateString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
  } catch {
    return iso;
  }
}

function formatDateTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function formatResponseTime(minutes: number | null): string {
  if (minutes === null) return "—";
  if (minutes < 60) return `${Math.round(minutes)}m`;
  const hours = minutes / 60;
  if (hours < 24) return `${hours.toFixed(1)}h`;
  return `${(hours / 24).toFixed(1)}d`;
}

function formatRate(value: number | null): string {
  if (value === null) return "—";
  return `${value.toFixed(1)}%`;
}

function formatRating(avg: number | null, count: number): string {
  if (avg === null || count === 0) return "—";
  return `${avg.toFixed(1)} / 5 (${count})`;
}

const OUTCOME_BADGE: Record<VendorActivityOrder["supplierOutcome"], { label: string; cls: string }> = {
  SERVED: { label: "Served", cls: "bg-emerald-100 text-emerald-800" },
  IN_PROGRESS: { label: "In Progress", cls: "bg-blue-100 text-blue-800" },
  QUOTED: { label: "Quoted", cls: "bg-indigo-100 text-indigo-800" },
  PENDING_RFQ: { label: "Pending RFQ", cls: "bg-amber-100 text-amber-800" },
  DECLINED: { label: "Declined", cls: "bg-rose-100 text-rose-800" },
  NOT_SELECTED: { label: "Not Selected", cls: "bg-slate-100 text-slate-700" },
  CANCELLED: { label: "Cancelled", cls: "bg-slate-100 text-slate-600" },
};

const TIMELINE_BADGE: Record<VendorTimelineEvent["type"], { label: string; dot: string }> = {
  VENDOR_JOINED: { label: "Joined", dot: "bg-slate-500" },
  VENDOR_KYC_UPDATED: { label: "KYC", dot: "bg-amber-500" },
  LISTING_CREATED: { label: "Listing", dot: "bg-teal-600" },
  QUOTE_SUBMITTED: { label: "Quote", dot: "bg-indigo-600" },
  RFQ_DECLINED: { label: "Declined", dot: "bg-rose-600" },
  PO_ISSUED: { label: "PO", dot: "bg-blue-600" },
  SUPPLIER_INVOICE_UPLOADED: { label: "Invoice", dot: "bg-sky-600" },
  SUPPLIER_INVOICE_CONFIRMED: { label: "Confirmed", dot: "bg-emerald-600" },
  SUPPLIER_PAYMENT_RECORDED: { label: "Payment", dot: "bg-emerald-700" },
  BUYER_RATING_RECEIVED: { label: "Buyer Rating", dot: "bg-amber-600" },
  ADMIN_REVIEW_RECEIVED: { label: "Admin Review", dot: "bg-purple-600" },
};

type ActiveTab = "orders" | "listings" | "timeline";
type OrderFilter = "ALL" | "SERVED" | "IN_PROGRESS" | "QUOTED" | "DECLINED" | "PENDING_RFQ";
type ListingFilter = "ALL" | "ACTIVE" | "INACTIVE";

export function VendorActivityPerformancePanel({ activity }: Props) {
  const [activeTab, setActiveTab] = useState<ActiveTab>("orders");
  const [orderFilter, setOrderFilter] = useState<OrderFilter>("ALL");
  const [listingFilter, setListingFilter] = useState<ListingFilter>("ALL");

  const filteredOrders = useMemo(() => {
    if (!activity) return [];
    if (orderFilter === "ALL") return activity.orders;
    return activity.orders.filter((o) => o.supplierOutcome === orderFilter);
  }, [activity, orderFilter]);

  const filteredListings = useMemo(() => {
    if (!activity) return [];
    if (listingFilter === "ALL") return activity.listings;
    if (listingFilter === "ACTIVE") return activity.listings.filter((l) => l.isActive);
    return activity.listings.filter((l) => !l.isActive);
  }, [activity, listingFilter]);

  if (!activity) {
    return (
      <section className="panel p-5">
        <h4 className="text-lg font-bold text-slate-950">Supplier Activity &amp; Performance</h4>
        <p className="mt-1 text-sm text-slate-600">Unable to load supplier activity history right now.</p>
      </section>
    );
  }

  const { last30Days, last365Days, inception } = activity.performance;

  const comparisonRows: Array<{ label: string; m1: string; y1: string; all: string }> = [
    {
      label: "Listings Created",
      m1: String(last30Days.listingsCreated),
      y1: String(last365Days.listingsCreated),
      all: String(inception.listingsCreated),
    },
    {
      label: "RFQs Received",
      m1: String(last30Days.rfqsReceived),
      y1: String(last365Days.rfqsReceived),
      all: String(inception.rfqsReceived),
    },
    {
      label: "Quotes Submitted (distinct orders)",
      m1: String(last30Days.quotesSubmitted),
      y1: String(last365Days.quotesSubmitted),
      all: String(inception.quotesSubmitted),
    },
    {
      label: "Quote Response Rate",
      m1: formatRate(last30Days.quoteResponseRate),
      y1: formatRate(last365Days.quoteResponseRate),
      all: formatRate(inception.quoteResponseRate),
    },
    {
      label: "Avg. Response Time",
      m1: formatResponseTime(last30Days.avgResponseMinutes),
      y1: formatResponseTime(last365Days.avgResponseMinutes),
      all: formatResponseTime(inception.avgResponseMinutes),
    },
    {
      label: "Orders Won",
      m1: String(last30Days.ordersWon),
      y1: String(last365Days.ordersWon),
      all: String(inception.ordersWon),
    },
    {
      label: "Orders Served (Delivered)",
      m1: String(last30Days.ordersServed),
      y1: String(last365Days.ordersServed),
      all: String(inception.ordersServed),
    },
    {
      label: "Orders In Progress",
      m1: String(last30Days.ordersInProgress),
      y1: String(last365Days.ordersInProgress),
      all: String(inception.ordersInProgress),
    },
    {
      label: "RFQs Declined",
      m1: String(last30Days.ordersDeclined),
      y1: String(last365Days.ordersDeclined),
      all: String(inception.ordersDeclined),
    },
    {
      label: "Fulfillment Rate (Served / Won)",
      m1: formatRate(last30Days.fulfillmentRate),
      y1: formatRate(last365Days.fulfillmentRate),
      all: formatRate(inception.fulfillmentRate),
    },
    {
      label: "Supplier Value Served (excl. markup)",
      m1: formatCurrency(last30Days.orderValueServed),
      y1: formatCurrency(last365Days.orderValueServed),
      all: formatCurrency(inception.orderValueServed),
    },
    {
      label: "Total Paid to Supplier",
      m1: formatCurrency(last30Days.totalPaidToSupplier),
      y1: formatCurrency(last365Days.totalPaidToSupplier),
      all: formatCurrency(inception.totalPaidToSupplier),
    },
    {
      label: "Buyer Rating",
      m1: formatRating(last30Days.avgBuyerRating, last30Days.buyerRatingCount),
      y1: formatRating(last365Days.avgBuyerRating, last365Days.buyerRatingCount),
      all: formatRating(inception.avgBuyerRating, inception.buyerRatingCount),
    },
    {
      label: "Admin Review Score",
      m1: formatRating(last30Days.avgAdminRating, last30Days.adminRatingCount),
      y1: formatRating(last365Days.avgAdminRating, last365Days.adminRatingCount),
      all: formatRating(inception.avgAdminRating, inception.adminRatingCount),
    },
  ];

  return (
    <section className="space-y-4">
      <div className="panel p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h4 className="text-lg font-bold text-slate-950">Supplier Activity &amp; Performance</h4>
            <p className="mt-0.5 text-xs text-slate-600">
              Vendor since {formatDate(activity.joinedAt)} · Status:{" "}
              <span className="font-semibold text-slate-900">{activity.kycStatus}</span>
              {" · "}
              As of {formatDateTime(activity.asOf)}
            </p>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <p className="text-xs text-slate-500">Listings</p>
            <p className="mt-1 text-xl font-extrabold text-slate-950">{activity.listingsSummary.total}</p>
            <p className="text-[11px] text-slate-600">
              {activity.listingsSummary.active} active · {activity.listingsSummary.inactive} inactive
            </p>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <p className="text-xs text-slate-500">RFQs Received</p>
            <p className="mt-1 text-xl font-extrabold text-slate-950">{inception.rfqsReceived}</p>
            <p className="text-[11px] text-slate-600">{inception.quotesSubmitted} quoted</p>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <p className="text-xs text-slate-500">Orders Won</p>
            <p className="mt-1 text-xl font-extrabold text-slate-950">{inception.ordersWon}</p>
            <p className="text-[11px] text-slate-600">{inception.ordersInProgress} in progress</p>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <p className="text-xs text-slate-500">Orders Served</p>
            <p className="mt-1 text-xl font-extrabold text-emerald-700">{inception.ordersServed}</p>
            <p className="text-[11px] text-slate-600">
              Fulfillment: {formatRate(inception.fulfillmentRate)}
            </p>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <p className="text-xs text-slate-500">Value Served</p>
            <p className="mt-1 text-xl font-extrabold text-slate-950">
              {formatCurrency(inception.orderValueServed)}
            </p>
            <p className="text-[11px] text-slate-600">Supplier-side value</p>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <p className="text-xs text-slate-500">Total Paid</p>
            <p className="mt-1 text-xl font-extrabold text-slate-950">
              {formatCurrency(inception.totalPaidToSupplier)}
            </p>
            <p className="text-[11px] text-slate-600">Recorded payouts</p>
          </div>
        </div>

        <div className="mt-5 overflow-x-auto">
          <h5 className="mb-2 text-sm font-bold text-slate-900">
            Performance Comparison: Past 1 Month vs Past 1 Year vs Since Inception
          </h5>
          <table className="min-w-full border border-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2 font-semibold">Metric</th>
                <th className="px-3 py-2 text-right font-semibold">Past 1 Month (30d)</th>
                <th className="px-3 py-2 text-right font-semibold">Past 1 Year (365d)</th>
                <th className="px-3 py-2 text-right font-semibold">Since Inception</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {comparisonRows.map((row) => (
                <tr key={row.label} className="hover:bg-slate-50/70">
                  <td className="px-3 py-2 font-medium text-slate-800">{row.label}</td>
                  <td className="px-3 py-2 text-right font-semibold text-slate-900">{row.m1}</td>
                  <td className="px-3 py-2 text-right font-semibold text-slate-900">{row.y1}</td>
                  <td className="px-3 py-2 text-right font-bold text-slate-950">{row.all}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="panel p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
          <div className="flex flex-wrap gap-2">
            {(
              [
                { key: "orders", label: `Orders & RFQs (${activity.ordersTotalCount})` },
                { key: "listings", label: `Product Listings (${activity.listingsSummary.total})` },
                { key: "timeline", label: `Activity Timeline (${activity.timeline.length})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key)}
                className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                  activeTab === tab.key
                    ? "bg-slate-900 text-white"
                    : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {activeTab === "orders" ? (
            <div className="flex flex-wrap gap-1.5">
              {(["ALL", "SERVED", "IN_PROGRESS", "QUOTED", "DECLINED", "PENDING_RFQ"] as const).map(
                (f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setOrderFilter(f)}
                    className={`rounded-md px-2 py-1 text-[11px] font-semibold ${
                      orderFilter === f
                        ? "bg-blue-700 text-white"
                        : "border border-slate-200 text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    {f === "ALL" ? "All" : OUTCOME_BADGE[f].label}
                  </button>
                )
              )}
            </div>
          ) : null}

          {activeTab === "listings" ? (
            <div className="flex flex-wrap gap-1.5">
              {(["ALL", "ACTIVE", "INACTIVE"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setListingFilter(f)}
                  className={`rounded-md px-2 py-1 text-[11px] font-semibold ${
                    listingFilter === f
                      ? "bg-blue-700 text-white"
                      : "border border-slate-200 text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  {f === "ALL" ? "All" : f === "ACTIVE" ? "Active" : "Inactive"}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        {activeTab === "orders" ? (
          <div className="mt-4 overflow-x-auto">
            {filteredOrders.length === 0 ? (
              <p className="py-6 text-center text-sm text-slate-500">No orders or RFQs match this filter.</p>
            ) : (
              <table className="min-w-full text-xs">
                <thead className="bg-slate-50 text-left text-slate-500">
                  <tr>
                    <th className="px-3 py-2 font-semibold">Order / Enquiry</th>
                    <th className="px-3 py-2 font-semibold">Date</th>
                    <th className="px-3 py-2 font-semibold">Items</th>
                    <th className="px-3 py-2 font-semibold">Outcome</th>
                    <th className="px-3 py-2 font-semibold">Order Status</th>
                    <th className="px-3 py-2 font-semibold">PO / Invoice</th>
                    <th className="px-3 py-2 text-right font-semibold">Supplier Value</th>
                    <th className="px-3 py-2 text-right font-semibold">Rating</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredOrders.map((order) => {
                    const badge = OUTCOME_BADGE[order.supplierOutcome];
                    return (
                      <tr key={order.id} className="align-top hover:bg-slate-50/60">
                        <td className="px-3 py-2 font-semibold text-slate-900">
                          <Link
                            href={`/orders/${order.id}`}
                            className="text-blue-700 hover:underline"
                          >
                            {order.orderNumber || order.enquiryId}
                          </Link>
                          {order.orderNumber && order.orderNumber !== order.enquiryId ? (
                            <p className="text-[11px] font-normal text-slate-500">{order.enquiryId}</p>
                          ) : null}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-slate-600">
                          {formatDate(order.createdAt)}
                        </td>
                        <td className="max-w-[220px] px-3 py-2 text-slate-700">
                          <p className="break-words">{order.itemsSummary}</p>
                          {order.quoteCount > 0 ? (
                            <p className="text-[11px] text-slate-500">{order.quoteCount} quote row(s)</p>
                          ) : null}
                          {order.declineReason ? (
                            <p className="text-[11px] text-rose-600">Reason: {order.declineReason}</p>
                          ) : null}
                        </td>
                        <td className="px-3 py-2">
                          <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold ${badge.cls}`}>
                            {badge.label}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-slate-700">
                          <p>{order.status}</p>
                          <p className="text-[11px] text-slate-500">{order.paymentStatus}</p>
                        </td>
                        <td className="px-3 py-2 text-slate-700">
                          {order.purchaseOrder ? (
                            <p>
                              {order.purchaseOrder.poNumber}{" "}
                              <span className="text-[11px] text-slate-500">
                                ({order.purchaseOrder.status})
                              </span>
                            </p>
                          ) : (
                            <p className="text-slate-400">No PO</p>
                          )}
                          {order.supplierInvoice ? (
                            <Link
                              href={`/supplier-invoices/${order.supplierInvoice.id}`}
                              className="text-[11px] text-blue-700 hover:underline"
                            >
                              {order.supplierInvoice.supplierInvoiceNumber || "Invoice"} ({order.supplierInvoice.status})
                            </Link>
                          ) : null}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-semibold text-slate-900">
                          {order.supplierValue > 0 ? formatCurrency(order.supplierValue) : "—"}
                          {order.supplierInvoice && order.supplierInvoice.paidAmount > 0 ? (
                            <p className="text-[11px] font-normal text-emerald-700">
                              Paid {formatCurrency(order.supplierInvoice.paidAmount)}
                            </p>
                          ) : null}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right text-slate-700">
                          {order.buyerRating ? `${order.buyerRating.overall.toFixed(1)} / 5` : "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            {activity.ordersTotalCount > activity.orders.length ? (
              <p className="mt-2 text-xs text-slate-500">
                Showing the latest {activity.orders.length} of {activity.ordersTotalCount} orders/RFQs. Performance
                metrics above include all {activity.ordersTotalCount}.
              </p>
            ) : null}
          </div>
        ) : null}

        {activeTab === "listings" ? (
          <div className="mt-4 overflow-x-auto">
            {filteredListings.length === 0 ? (
              <p className="py-6 text-center text-sm text-slate-500">No listings match this filter.</p>
            ) : (
              <table className="min-w-full text-xs">
                <thead className="bg-slate-50 text-left text-slate-500">
                  <tr>
                    <th className="px-3 py-2 font-semibold">Material</th>
                    <th className="px-3 py-2 font-semibold">Category</th>
                    <th className="px-3 py-2 font-semibold">Brand / Grade</th>
                    <th className="px-3 py-2 text-right font-semibold">Base Price</th>
                    <th className="px-3 py-2 text-right font-semibold">Stock</th>
                    <th className="px-3 py-2 text-right font-semibold">Price Updates</th>
                    <th className="px-3 py-2 font-semibold">Status</th>
                    <th className="px-3 py-2 font-semibold">Listed On</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredListings.map((item) => (
                    <tr key={item.id} className="hover:bg-slate-50/60">
                      <td className="px-3 py-2 font-semibold text-slate-900">{item.name}</td>
                      <td className="px-3 py-2 text-slate-700">{item.category}</td>
                      <td className="px-3 py-2 text-slate-600">
                        {[item.brand, item.grade].filter(Boolean).join(" · ") || "—"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right font-semibold text-slate-900">
                        {formatCurrency(item.basePrice)} / {item.unit}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right text-slate-700">
                        {item.stock} {item.unit}
                      </td>
                      <td className="px-3 py-2 text-right text-slate-700">{item.priceUpdatesCount}</td>
                      <td className="px-3 py-2">
                        <span
                          className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                            item.isActive
                              ? "bg-emerald-100 text-emerald-800"
                              : "bg-slate-200 text-slate-700"
                          }`}
                        >
                          {item.isActive ? "Active" : "Inactive"}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-slate-600">
                        {formatDate(item.createdAt)}
                        <p className="text-[11px] text-slate-400">Upd {formatDate(item.updatedAt)}</p>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        ) : null}

        {activeTab === "timeline" ? (
          <div className="mt-4 space-y-2">
            {activity.timeline.length === 0 ? (
              <p className="py-6 text-center text-sm text-slate-500">No recorded activity yet.</p>
            ) : (
              activity.timeline.map((event) => {
                const style = TIMELINE_BADGE[event.type];
                return (
                  <div
                    key={event.id}
                    className="flex items-start justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2.5 text-xs"
                  >
                    <div className="flex min-w-0 items-start gap-2.5">
                      <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${style.dot}`} />
                      <div className="min-w-0">
                        <p className="font-semibold text-slate-900">
                          <span className="mr-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-slate-600">
                            {style.label}
                          </span>
                          {event.title}
                        </p>
                        {event.detail ? (
                          <p className="mt-0.5 break-words text-slate-600">{event.detail}</p>
                        ) : null}
                        <div className="mt-1 flex flex-wrap gap-2">
                          {event.orderId ? (
                            <Link
                              href={`/orders/${event.orderId}`}
                              className="font-semibold text-blue-700 hover:underline"
                            >
                              View Order
                            </Link>
                          ) : null}
                          {event.supplierInvoiceId ? (
                            <Link
                              href={`/supplier-invoices/${event.supplierInvoiceId}`}
                              className="font-semibold text-blue-700 hover:underline"
                            >
                              View Supplier Invoice
                            </Link>
                          ) : null}
                        </div>
                      </div>
                    </div>
                    <span className="shrink-0 whitespace-nowrap text-[11px] text-slate-500">
                      {formatDateTime(event.timestamp)}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        ) : null}
      </div>
    </section>
  );
}

