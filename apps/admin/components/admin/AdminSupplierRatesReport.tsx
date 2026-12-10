"use client";

import { useEffect, useRef, useState } from "react";
import { formatCurrency } from "@/lib/currency";

type OrderSummary = {
  id: string;
  orderRef: string;
  enquiryId: string | null;
  orderNumber: string | null;
  status: string;
  createdAt: string;
  buyerName: string;
  itemCount: number;
  quotedSupplierCount: number;
  totalRateEntries: number;
};

type RateRow = {
  orderId: string;
  orderRef: string;
  orderDate: string;
  orderStatus: string;
  buyerName: string;
  lineItemId: string;
  productName: string;
  quantity: number;
  unit: string;
  supplierId: string;
  supplierName: string;
  rateSource: "QUOTED" | "CONFIRMED" | "CATALOG";
  rateSourceLabel: string;
  supplierUnitPrice: number;
  buyerUnitPrice: number | null;
  extraCharges: number;
  supplierLineTotal: number;
  rateStatus: string;
  isSelected: boolean;
  leadTimeDays: number | null;
  quotedAt: string | null;
};

type ReportPreviewResponse = {
  orders: OrderSummary[];
  rows: RateRow[];
  summary: {
    totalOrdersCount: number;
    selectedOrdersCount: number;
    totalLineItemsCount: number;
    totalRateRowsCount: number;
    distinctSuppliersCount: number;
    distinctBuyersCount: number;
  };
};

function toYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getPresetRange(preset: "all" | "this-month" | "last-month" | "this-fy"): { from: string; to: string } {
  const now = new Date();
  if (preset === "all") return { from: "", to: "" };
  if (preset === "this-month") {
    return { from: toYmd(new Date(now.getFullYear(), now.getMonth(), 1)), to: toYmd(now) };
  }
  if (preset === "last-month") {
    return {
      from: toYmd(new Date(now.getFullYear(), now.getMonth() - 1, 1)),
      to: toYmd(new Date(now.getFullYear(), now.getMonth(), 0)),
    };
  }
  const fyStartYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  return { from: `${fyStartYear}-04-01`, to: toYmd(now) };
}

function formatDateDisplay(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

async function triggerFileDownload(url: string, fallbackName: string): Promise<void> {
  const res = await fetch(url, { method: "GET", cache: "no-store" });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || "Failed to download report.");
  }
  const blob = await res.blob();
  const disposition = res.headers.get("Content-Disposition") || "";
  const match = disposition.match(/filename="([^"]+)"/);
  const fileName = match ? match[1] : fallbackName;

  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(objectUrl);
}

export function AdminSupplierRatesReport() {
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [maskSupplier, setMaskSupplier] = useState(false);
  const [maskBuyer, setMaskBuyer] = useState(false);
  const [includeCandidateRates, setIncludeCandidateRates] = useState(false);

  const [selectedOrderIds, setSelectedOrderIds] = useState<string[] | null>(null);
  const lastFilterKeyRef = useRef<string>("");

  const [preview, setPreview] = useState<ReportPreviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [downloadingFormat, setDownloadingFormat] = useState<"csv" | "pdf" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const filterKey = `${dateFrom}|${dateTo}|${statusFilter}`;

  function buildQuery(options: { includePreview: boolean; format?: "csv" | "pdf"; orderIdsOverride?: string[] | null }): string {
    const params = new URLSearchParams();
    if (options.includePreview) params.set("preview", "1");
    if (options.format) params.set("format", options.format);
    if (dateFrom) params.set("dateFrom", dateFrom);
    if (dateTo) params.set("dateTo", dateTo);
    if (statusFilter !== "ALL") params.set("status", statusFilter);
    if (maskSupplier) params.set("maskSupplier", "1");
    if (maskBuyer) params.set("maskBuyer", "1");
    if (includeCandidateRates) params.set("includeCandidateRates", "1");

    const idsToSend = options.orderIdsOverride !== undefined ? options.orderIdsOverride : selectedOrderIds;
    if (idsToSend !== null) {
      params.set("orderIds", idsToSend.join(","));
    }
    return params.toString();
  }

  useEffect(() => {
    let cancelled = false;
    const isFilterReset = lastFilterKeyRef.current !== filterKey;
    const effectiveOrderIds = isFilterReset ? null : selectedOrderIds;

    setLoading(true);
    setError(null);

    fetch(`/api/admin/reports/supplier-rates?${buildQuery({ includePreview: true, orderIdsOverride: effectiveOrderIds })}`, {
      cache: "no-store",
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Failed to load supplier rates report.");
        return data as ReportPreviewResponse;
      })
      .then((data) => {
        if (cancelled) return;
        setPreview(data);
        if (isFilterReset) {
          lastFilterKeyRef.current = filterKey;
          setSelectedOrderIds(data.orders.map((o) => o.id));
        }
      })
      .catch((err: any) => {
        if (!cancelled) setError(err?.message || "Failed to load supplier rates report.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dateFrom, dateTo, statusFilter, maskSupplier, maskBuyer, includeCandidateRates, selectedOrderIds]);

  const orders = preview?.orders ?? [];
  const rows = preview?.rows ?? [];
  const selectedSet = new Set(selectedOrderIds ?? orders.map((o) => o.id));

  function toggleOrder(orderId: string) {
    const current = selectedOrderIds ?? orders.map((o) => o.id);
    if (current.includes(orderId)) {
      setSelectedOrderIds(current.filter((id) => id !== orderId));
    } else {
      setSelectedOrderIds([...current, orderId]);
    }
  }

  function selectAllOrders() {
    setSelectedOrderIds(orders.map((o) => o.id));
  }

  function clearSelectedOrders() {
    setSelectedOrderIds([]);
  }

  async function handleDownload(format: "csv" | "pdf") {
    setDownloadingFormat(format);
    setError(null);
    try {
      await triggerFileDownload(
        `/api/admin/reports/supplier-rates?${buildQuery({ includePreview: false, format })}`,
        `supplier-rates-report.${format}`
      );
    } catch (err: any) {
      setError(err?.message || `Failed to export ${format.toUpperCase()} report.`);
    } finally {
      setDownloadingFormat(null);
    }
  }

  const canDownload = !loading && downloadingFormat === null && rows.length > 0;

  return (
    <section className="panel space-y-5 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-extrabold text-slate-950">Product-Wise Supplier Rates Report</h2>
          <p className="text-xs text-slate-500">
            Compare all supplier-quoted rates per product across placed orders, select specific orders by date range, and optionally mask supplier or buyer names.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={!canDownload}
            onClick={() => handleDownload("csv")}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-900 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {downloadingFormat === "csv" ? "Generating CSV..." : `Download CSV (${rows.length})`}
          </button>
          <button
            type="button"
            disabled={!canDownload}
            onClick={() => handleDownload("pdf")}
            className="rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-bold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {downloadingFormat === "pdf" ? "Generating PDF..." : `Download PDF (${rows.length})`}
          </button>
        </div>
      </div>

      {/* Filters & Masking Controls */}
      <div className="grid gap-3 md:grid-cols-4">
        <div>
          <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">From Date</label>
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
          />
        </div>
        <div>
          <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">To Date</label>
          <input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
          />
        </div>
        <div>
          <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">Order Status</label>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
          >
            <option value="ALL">All Orders Placed</option>
            <option value="PLACED">Placed (Enquiry)</option>
            <option value="PROCESSING">Processing</option>
            <option value="DISPATCHED">Dispatched</option>
            <option value="OUT_FOR_DELIVERY">Out for Delivery</option>
            <option value="DELIVERED">Delivered</option>
            <option value="CANCELLED">Cancelled</option>
          </select>
        </div>
        <div className="flex flex-col justify-end">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ["all", "All Dates"],
                ["this-month", "This Month"],
                ["last-month", "Last Month"],
                ["this-fy", "This FY"],
              ] as const
            ).map(([preset, label]) => (
              <button
                key={preset}
                type="button"
                onClick={() => {
                  const range = getPresetRange(preset);
                  setDateFrom(range.from);
                  setDateTo(range.to);
                }}
                className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Masking & Source Options */}
      <div className="flex flex-wrap items-center gap-6 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-xs">
        <label className="inline-flex cursor-pointer items-center gap-2 font-semibold text-slate-800">
          <input
            type="checkbox"
            checked={maskSupplier}
            onChange={(e) => setMaskSupplier(e.target.checked)}
            className="h-4 w-4 rounded border-slate-300 text-slate-900"
          />
          Mask Supplier Names (Supplier 1, Supplier 2…)
        </label>

        <label className="inline-flex cursor-pointer items-center gap-2 font-semibold text-slate-800">
          <input
            type="checkbox"
            checked={maskBuyer}
            onChange={(e) => setMaskBuyer(e.target.checked)}
            className="h-4 w-4 rounded border-slate-300 text-slate-900"
          />
          Mask Buyer Names (Buyer 1, Buyer 2…)
        </label>

        <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-slate-700">
          <input
            type="checkbox"
            checked={includeCandidateRates}
            onChange={(e) => setIncludeCandidateRates(e.target.checked)}
            className="h-4 w-4 rounded border-slate-300 text-slate-900"
          />
          Include Initial Catalog Rates (non-quoting candidates)
        </label>
      </div>

      {error ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs font-medium text-rose-700">
          {error}
        </div>
      ) : null}

      {/* Selectable Orders List */}
      <div className="space-y-2 rounded-xl border border-slate-200 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
              Select Orders ({preview?.summary.selectedOrdersCount ?? 0} of {orders.length} selected)
            </h3>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={selectAllOrders}
              disabled={orders.length === 0}
              className="rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Select All
            </button>
            <button
              type="button"
              onClick={clearSelectedOrders}
              disabled={selectedSet.size === 0}
              className="rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Clear
            </button>
          </div>
        </div>

        <div className="max-h-56 overflow-y-auto rounded-lg border border-slate-100">
          <table className="min-w-full text-xs">
            <thead className="sticky top-0 bg-slate-50 text-left text-[11px] font-semibold text-slate-500">
              <tr>
                <th className="w-10 px-3 py-2">Pick</th>
                <th className="px-3 py-2">Order Ref</th>
                <th className="px-3 py-2">Date</th>
                <th className="px-3 py-2">Buyer</th>
                <th className="px-3 py-2">Items</th>
                <th className="px-3 py-2">Rate Entries</th>
                <th className="px-3 py-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && orders.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-3 py-4 text-center text-slate-500">
                    Loading matching orders…
                  </td>
                </tr>
              ) : orders.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-3 py-4 text-center text-slate-500">
                    No orders found for this date range and status.
                  </td>
                </tr>
              ) : (
                orders.map((order) => (
                  <tr
                    key={order.id}
                    onClick={() => toggleOrder(order.id)}
                    className={`cursor-pointer hover:bg-slate-50 ${selectedSet.has(order.id) ? "bg-emerald-50/40" : ""}`}
                  >
                    <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={selectedSet.has(order.id)}
                        onChange={() => toggleOrder(order.id)}
                        aria-label={`Select order ${order.orderRef}`}
                        className="h-4 w-4 rounded border-slate-300 text-slate-900"
                      />
                    </td>
                    <td className="px-3 py-2 font-mono font-bold text-slate-900">{order.orderRef}</td>
                    <td className="px-3 py-2 text-slate-600">{formatDateDisplay(order.createdAt)}</td>
                    <td className="px-3 py-2 text-slate-800">{order.buyerName}</td>
                    <td className="px-3 py-2 text-slate-700">{order.itemCount}</td>
                    <td className="px-3 py-2 text-slate-700">{order.totalRateEntries}</td>
                    <td className="px-3 py-2">
                      <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                        {order.status}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Summary Bar */}
      <div className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 sm:grid-cols-4">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Selected Orders</p>
          <p className="mt-1 text-xl font-extrabold text-slate-950">{preview?.summary.selectedOrdersCount ?? 0}</p>
        </div>
        <div>
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Products / Line Items</p>
          <p className="mt-1 text-xl font-extrabold text-slate-950">{preview?.summary.totalLineItemsCount ?? 0}</p>
        </div>
        <div>
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Total Supplier Rates</p>
          <p className="mt-1 text-xl font-extrabold text-slate-950">{preview?.summary.totalRateRowsCount ?? 0}</p>
        </div>
        <div>
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Distinct Suppliers</p>
          <p className="mt-1 text-xl font-extrabold text-slate-950">{preview?.summary.distinctSuppliersCount ?? 0}</p>
        </div>
      </div>

      {/* Product-Wise Supplier Rates Preview Table */}
      <div className="overflow-x-auto rounded-xl border border-slate-200">
        <table className="min-w-full text-xs">
          <thead className="bg-slate-50 text-left text-[11px] font-bold uppercase tracking-wider text-slate-500">
            <tr>
              <th className="px-3 py-3">Order Ref</th>
              <th className="px-3 py-3">Date</th>
              <th className="px-3 py-3">Buyer</th>
              <th className="px-3 py-3">Product</th>
              <th className="px-3 py-3 text-right">Qty</th>
              <th className="px-3 py-3">Supplier</th>
              <th className="px-3 py-3 text-right">Supplier Rate</th>
              <th className="px-3 py-3 text-right">Buyer Rate</th>
              <th className="px-3 py-3 text-right">Extra Charges</th>
              <th className="px-3 py-3 text-right">Sup. Value</th>
              <th className="px-3 py-3">Source / Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? (
              <tr>
                <td colSpan={11} className="px-4 py-8 text-center text-slate-500">
                  Loading product-wise supplier rates…
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={11} className="px-4 py-8 text-center text-slate-500">
                  {selectedSet.size === 0
                    ? "Select at least one order above to preview and download supplier rates."
                    : "No supplier rates recorded for the selected orders."}
                </td>
              </tr>
            ) : (
              rows.map((row, idx) => (
                <tr
                  key={`${row.lineItemId}-${row.supplierId}-${idx}`}
                  className={row.isSelected ? "bg-emerald-50/40" : "hover:bg-slate-50"}
                >
                  <td className="px-3 py-2.5 font-mono font-bold text-slate-900">{row.orderRef}</td>
                  <td className="px-3 py-2.5 text-slate-600">{formatDateDisplay(row.orderDate)}</td>
                  <td className="px-3 py-2.5 text-slate-800">{row.buyerName}</td>
                  <td className="px-3 py-2.5 font-medium text-slate-900">{row.productName}</td>
                  <td className="px-3 py-2.5 text-right text-slate-700">
                    {row.quantity} {row.unit}
                  </td>
                  <td className="px-3 py-2.5 font-semibold text-slate-900">{row.supplierName}</td>
                  <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-950">
                    {formatCurrency(row.supplierUnitPrice)}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-slate-700">
                    {row.buyerUnitPrice !== null ? formatCurrency(row.buyerUnitPrice) : "—"}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-slate-600">
                    {row.extraCharges > 0 ? formatCurrency(row.extraCharges) : "—"}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono font-semibold text-slate-800">
                    {formatCurrency(row.supplierLineTotal)}
                  </td>
                  <td className="px-3 py-2.5">
                    <span
                      className={`inline-flex rounded px-2 py-0.5 text-[10px] font-semibold ${
                        row.isSelected
                          ? "bg-emerald-100 text-emerald-800"
                          : row.rateSource === "CATALOG"
                            ? "bg-amber-100 text-amber-800"
                            : "bg-slate-100 text-slate-700"
                      }`}
                    >
                      {row.isSelected ? `${row.rateSourceLabel} · Selected` : row.rateSourceLabel}
                    </span>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

