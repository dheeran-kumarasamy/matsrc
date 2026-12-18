"use client";

import { useEffect, useRef, useState } from "react";
import { formatCurrency } from "@/lib/currency";

type ReportFieldKey =
  | "orderRef"
  | "orderDate"
  | "orderStatus"
  | "buyerName"
  | "productName"
  | "quantity"
  | "supplierColumns"
  | "lowestRate"
  | "highestRate"
  | "rateSpread"
  | "quotedCount"
  | "winningSupplier"
  | "winningRate"
  | "buyerRate";

const REPORT_FIELD_OPTIONS: Array<{
  key: ReportFieldKey;
  label: string;
  defaultEnabled: boolean;
}> = [
    { key: "orderRef", label: "Order Ref", defaultEnabled: true },
    { key: "orderDate", label: "Order Date", defaultEnabled: true },
    { key: "orderStatus", label: "Order Status", defaultEnabled: false },
    { key: "buyerName", label: "Buyer Name", defaultEnabled: true },
    { key: "productName", label: "Product", defaultEnabled: true },
    { key: "quantity", label: "Qty & Unit", defaultEnabled: true },
    { key: "supplierColumns", label: "Supplier Rates (Side-by-Side)", defaultEnabled: true },
    { key: "lowestRate", label: "Lowest Rate", defaultEnabled: true },
    { key: "highestRate", label: "Highest Rate", defaultEnabled: true },
    { key: "rateSpread", label: "Rate Spread", defaultEnabled: true },
    { key: "quotedCount", label: "Suppliers Count", defaultEnabled: false },
    { key: "winningSupplier", label: "Selected Supplier", defaultEnabled: true },
    { key: "winningRate", label: "Selected Rate", defaultEnabled: false },
    { key: "buyerRate", label: "Buyer Rate", defaultEnabled: false },
  ];

const DEFAULT_REPORT_FIELDS: ReportFieldKey[] = REPORT_FIELD_OPTIONS.filter((f) => f.defaultEnabled).map(
  (f) => f.key
);

const DEFAULT_BUYER_DELIVERED_FIELDS: ReportFieldKey[] = [
  "orderRef",
  "orderDate",
  "buyerName",
  "productName",
  "quantity",
  "supplierColumns",
  "lowestRate",
  "highestRate",
  "rateSpread",
  "winningSupplier",
  "winningRate",
];

const SUPPLIER_SHAREABLE_FIELDS: ReportFieldKey[] = [
  "orderRef",
  "orderDate",
  "productName",
  "quantity",
  "supplierColumns",
  "lowestRate",
  "highestRate",
  "rateSpread",
  "winningSupplier",
];

const ALL_REPORT_FIELDS: ReportFieldKey[] = REPORT_FIELD_OPTIONS.map((f) => f.key);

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

type SupplierColumnSummary = {
  supplierId: string;
  supplierName: string;
  quotedLinesCount: number;
  lowestLinesCount: number;
};

type SupplierCellRate = {
  supplierId: string;
  supplierName: string;
  supplierUnitPrice: number;
  buyerUnitPrice: number | null;
  extraCharges: number;
  rateSource: "QUOTED" | "CONFIRMED" | "CATALOG";
  rateSourceLabel: string;
  rateStatus: string;
  isSelected: boolean;
  isLowest: boolean;
  leadTimeDays: number | null;
  quotedAt: string | null;
};

type SupplierRateComparisonRow = {
  orderId: string;
  orderRef: string;
  orderDate: string;
  orderStatus: string;
  buyerName: string;
  lineItemId: string;
  productName: string;
  quantity: number;
  unit: string;
  ratesBySupplier: Record<string, SupplierCellRate>;
  lowestRate: number | null;
  highestRate: number | null;
  rateSpread: number | null;
  quotedCount: number;
  winningSupplier: string | null;
  winningRate: number | null;
  buyerRate: number | null;
};

type ReportPreviewResponse = {
  orders: OrderSummary[];
  suppliers: SupplierColumnSummary[];
  rows: SupplierRateComparisonRow[];
  selectedFields: ReportFieldKey[];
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

export function AdminSupplierRatesReport({
  mode = "supplier",
}: {
  mode?: "supplier" | "buyer-delivered";
}) {
  const isBuyerDelivered = mode === "buyer-delivered";
  const apiEndpoint = isBuyerDelivered
    ? "/api/admin/reports/buyer-delivered-rates"
    : "/api/admin/reports/supplier-rates";
  const downloadPrefix = isBuyerDelivered
    ? "buyer-delivered-rates-report"
    : "supplier-rates-report";
  const initialFields = isBuyerDelivered ? DEFAULT_BUYER_DELIVERED_FIELDS : DEFAULT_REPORT_FIELDS;

  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [maskSupplier, setMaskSupplier] = useState(false);
  const [maskBuyer, setMaskBuyer] = useState(false);
  const [includeCandidateRates, setIncludeCandidateRates] = useState(false);
  const [selectedFields, setSelectedFields] = useState<ReportFieldKey[]>(initialFields);

  const [selectedOrderIds, setSelectedOrderIds] = useState<string[] | null>(null);
  const lastFilterKeyRef = useRef<string>("");

  const [preview, setPreview] = useState<ReportPreviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [downloadingFormat, setDownloadingFormat] = useState<"csv" | "pdf" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const filterKey = `${dateFrom}|${dateTo}|${statusFilter}`;
  const orderedSelectedFields = REPORT_FIELD_OPTIONS.map((f) => f.key).filter((k) =>
    selectedFields.includes(k)
  );

  function buildQuery(options: { includePreview: boolean; format?: "csv" | "pdf"; orderIdsOverride?: string[] | null }): string {
    const params = new URLSearchParams();
    if (options.includePreview) params.set("preview", "1");
    if (options.format) params.set("format", options.format);
    if (dateFrom) params.set("dateFrom", dateFrom);
    if (dateTo) params.set("dateTo", dateTo);
    if (statusFilter !== "ALL") params.set("status", statusFilter);
    if (maskSupplier) params.set("maskSupplier", "1");
    if (maskBuyer) params.set("maskBuyer", "1");
    if (!isBuyerDelivered && includeCandidateRates) params.set("includeCandidateRates", "1");
    if (orderedSelectedFields.length > 0) {
      params.set("fields", orderedSelectedFields.join(","));
    }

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

    fetch(`${apiEndpoint}?${buildQuery({ includePreview: true, orderIdsOverride: effectiveOrderIds })}`, {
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
      .catch((err: unknown) => {
        if (!cancelled) {
          const message = err instanceof Error ? err.message : "Failed to load supplier rates report.";
          setError(message);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dateFrom, dateTo, statusFilter, maskSupplier, maskBuyer, includeCandidateRates, selectedOrderIds, selectedFields]);

  const orders = preview?.orders ?? [];
  const suppliers = preview?.suppliers ?? [];
  const rows = preview?.rows ?? [];
  const selectedSet = new Set(selectedOrderIds ?? orders.map((o) => o.id));
  const selectedFieldSet = new Set(orderedSelectedFields);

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

  function toggleField(fieldKey: ReportFieldKey) {
    if (selectedFields.includes(fieldKey)) {
      setSelectedFields(selectedFields.filter((f) => f !== fieldKey));
    } else {
      setSelectedFields([...selectedFields, fieldKey]);
    }
  }

  function applySupplierShareablePreset() {
    setSelectedFields(SUPPLIER_SHAREABLE_FIELDS);
    setMaskSupplier(true);
    setMaskBuyer(true);
  }

  async function handleDownload(format: "csv" | "pdf") {
    setDownloadingFormat(format);
    setError(null);
    try {
      await triggerFileDownload(
        `${apiEndpoint}?${buildQuery({ includePreview: false, format })}`,
        `${downloadPrefix}.${format}`
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : `Failed to export ${format.toUpperCase()} report.`;
      setError(message);
    } finally {
      setDownloadingFormat(null);
    }
  }

  const canDownload =
    !loading && downloadingFormat === null && rows.length > 0 && orderedSelectedFields.length > 0;

  // Compute table column count for empty/loading state spanning
  const tableColCount = orderedSelectedFields.reduce((sum, key) => {
    if (key === "supplierColumns") return sum + Math.max(suppliers.length, 1);
    return sum + 1;
  }, 0);

  return (
    <section className="panel space-y-5 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-extrabold text-slate-950">
            {isBuyerDelivered ? "Final Rates Delivered to Buyer Report" : "Product-Wise Supplier Rates Report"}
          </h2>
          <p className="text-xs text-slate-500">
            {isBuyerDelivered
              ? "Comparable product-wise view of only the final rates exposed to buyers and the selected rate. Quotes rejected by admin or not exposed to buyers are excluded."
              : "Side-by-side comparison of supplier rates per product across placed orders, with customisable fields and supplier/buyer masking for sharing rate benchmarks."}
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

      {/* Filters & Date Presets */}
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

        {!isBuyerDelivered ? (
          <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-slate-700">
            <input
              type="checkbox"
              checked={includeCandidateRates}
              onChange={(e) => setIncludeCandidateRates(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-slate-900"
            />
            Include Initial Catalog Rates (non-quoting candidates)
          </label>
        ) : null}
      </div>

      {/* Customisable Report Fields */}
      <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
              Customise Report Fields ({orderedSelectedFields.length} of {REPORT_FIELD_OPTIONS.length} selected)
            </h3>
            <p className="text-[11px] text-slate-500">
              Selected columns apply to both the side-by-side preview below and the downloaded CSV / PDF.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={applySupplierShareablePreset}
              className="rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100"
            >
              Supplier Comparison View (Masked)
            </button>
            <button
              type="button"
              onClick={() => setSelectedFields(initialFields)}
              className="rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
            >
              Default Fields
            </button>
            <button
              type="button"
              onClick={() => setSelectedFields(ALL_REPORT_FIELDS)}
              className="rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
            >
              Select All
            </button>
          </div>
        </div>

        <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-4 lg:grid-cols-5">
          {REPORT_FIELD_OPTIONS.map((field) => {
            const checked = selectedFieldSet.has(field.key);
            return (
              <label
                key={field.key}
                className={`inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-xs transition ${checked
                    ? "border-slate-900 bg-slate-50 font-semibold text-slate-900"
                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  }`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleField(field.key)}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900"
                />
                <span className="truncate">{field.label}</span>
              </label>
            );
          })}
        </div>

        {orderedSelectedFields.length === 0 ? (
          <p className="text-xs font-medium text-amber-700">
            Select at least one field to preview and export the report.
          </p>
        ) : null}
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
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Comparable Product Lines</p>
          <p className="mt-1 text-xl font-extrabold text-slate-950">{preview?.summary.totalLineItemsCount ?? 0}</p>
        </div>
        <div>
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Total Supplier Quotes</p>
          <p className="mt-1 text-xl font-extrabold text-slate-950">{preview?.summary.totalRateRowsCount ?? 0}</p>
        </div>
        <div>
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Distinct Suppliers</p>
          <p className="mt-1 text-xl font-extrabold text-slate-950">{preview?.summary.distinctSuppliersCount ?? 0}</p>
        </div>
      </div>

      {/* Side-by-Side Comparable Product-Wise Supplier Rates Preview Table */}
      {orderedSelectedFields.length > 0 ? (
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="min-w-full text-xs">
            <thead className="bg-slate-50 text-left text-[11px] font-bold uppercase tracking-wider text-slate-500">
              <tr>
                {orderedSelectedFields.map((fieldKey) => {
                  if (fieldKey === "supplierColumns") {
                    if (suppliers.length === 0) {
                      return (
                        <th key="supplier-empty" className="px-3 py-3 text-right">
                          Supplier Rates
                        </th>
                      );
                    }
                    return suppliers.map((sup) => (
                      <th
                        key={`sup-hdr-${sup.supplierId}`}
                        className="border-l border-slate-200/80 bg-slate-100/70 px-3 py-3 text-right"
                      >
                        <div className="font-bold text-slate-800">{sup.supplierName}</div>
                        <div className="mt-0.5 text-[10px] font-medium normal-case text-slate-500">
                          {sup.quotedLinesCount} quoted · {sup.lowestLinesCount} lowest
                        </div>
                      </th>
                    ));
                  }

                  const alignRight =
                    fieldKey === "quantity" ||
                    fieldKey === "lowestRate" ||
                    fieldKey === "highestRate" ||
                    fieldKey === "rateSpread" ||
                    fieldKey === "quotedCount" ||
                    fieldKey === "winningRate" ||
                    fieldKey === "buyerRate";

                  const label = REPORT_FIELD_OPTIONS.find((f) => f.key === fieldKey)?.label ?? fieldKey;
                  return (
                    <th key={fieldKey} className={`px-3 py-3 ${alignRight ? "text-right" : ""}`}>
                      {label}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={Math.max(tableColCount, 1)} className="px-4 py-8 text-center text-slate-500">
                    Loading comparable product-wise supplier rates…
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={Math.max(tableColCount, 1)} className="px-4 py-8 text-center text-slate-500">
                    {selectedSet.size === 0
                      ? "Select at least one order above to preview and download supplier rates."
                      : "No supplier rates recorded for the selected orders."}
                  </td>
                </tr>
              ) : (
                rows.map((row) => (
                  <tr key={row.lineItemId} className="hover:bg-slate-50/70">
                    {orderedSelectedFields.map((fieldKey) => {
                      if (fieldKey === "orderRef") {
                        return (
                          <td key="orderRef" className="whitespace-nowrap px-3 py-2.5 font-mono font-bold text-slate-900">
                            {row.orderRef}
                          </td>
                        );
                      }
                      if (fieldKey === "orderDate") {
                        return (
                          <td key="orderDate" className="whitespace-nowrap px-3 py-2.5 text-slate-600">
                            {formatDateDisplay(row.orderDate)}
                          </td>
                        );
                      }
                      if (fieldKey === "orderStatus") {
                        return (
                          <td key="orderStatus" className="whitespace-nowrap px-3 py-2.5">
                            <span className="rounded bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-700">
                              {row.orderStatus}
                            </span>
                          </td>
                        );
                      }
                      if (fieldKey === "buyerName") {
                        return (
                          <td key="buyerName" className="whitespace-nowrap px-3 py-2.5 text-slate-800">
                            {row.buyerName}
                          </td>
                        );
                      }
                      if (fieldKey === "productName") {
                        return (
                          <td key="productName" className="min-w-[180px] px-3 py-2.5 font-medium text-slate-900">
                            {row.productName}
                          </td>
                        );
                      }
                      if (fieldKey === "quantity") {
                        return (
                          <td key="quantity" className="whitespace-nowrap px-3 py-2.5 text-right text-slate-700">
                            {row.quantity} {row.unit}
                          </td>
                        );
                      }
                      if (fieldKey === "supplierColumns") {
                        if (suppliers.length === 0) {
                          return (
                            <td key="sup-empty-cell" className="px-3 py-2.5 text-right text-slate-400">
                              —
                            </td>
                          );
                        }
                        return suppliers.map((sup) => {
                          const cell = row.ratesBySupplier[sup.supplierId];
                          if (!cell) {
                            return (
                              <td
                                key={`cell-${sup.supplierId}`}
                                className="border-l border-slate-100 px-3 py-2.5 text-right text-slate-300"
                              >
                                —
                              </td>
                            );
                          }
                          return (
                            <td
                              key={`cell-${sup.supplierId}`}
                              className={`border-l border-slate-100 px-3 py-2.5 text-right align-top ${cell.isLowest ? "bg-emerald-50/70" : ""
                                }`}
                            >
                              <div className="font-mono font-bold text-slate-950">
                                {formatCurrency(
                                  isBuyerDelivered
                                    ? cell.buyerUnitPrice ?? cell.supplierUnitPrice
                                    : cell.supplierUnitPrice
                                )}
                              </div>
                              <div className="mt-0.5 flex flex-wrap justify-end gap-1">
                                {cell.isLowest ? (
                                  <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                                    Lowest
                                  </span>
                                ) : null}
                                {cell.isSelected ? (
                                  <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                                    Selected
                                  </span>
                                ) : null}
                                {cell.rateSource === "CATALOG" ? (
                                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                                    Catalog
                                  </span>
                                ) : null}
                              </div>
                            </td>
                          );
                        });
                      }
                      if (fieldKey === "lowestRate") {
                        return (
                          <td
                            key="lowestRate"
                            className="whitespace-nowrap px-3 py-2.5 text-right font-mono font-bold text-emerald-800"
                          >
                            {row.lowestRate !== null ? formatCurrency(row.lowestRate) : "—"}
                          </td>
                        );
                      }
                      if (fieldKey === "highestRate") {
                        return (
                          <td key="highestRate" className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-slate-700">
                            {row.highestRate !== null ? formatCurrency(row.highestRate) : "—"}
                          </td>
                        );
                      }
                      if (fieldKey === "rateSpread") {
                        return (
                          <td key="rateSpread" className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-slate-700">
                            {row.rateSpread !== null ? formatCurrency(row.rateSpread) : "—"}
                          </td>
                        );
                      }
                      if (fieldKey === "quotedCount") {
                        return (
                          <td key="quotedCount" className="whitespace-nowrap px-3 py-2.5 text-right text-slate-700">
                            {row.quotedCount}
                          </td>
                        );
                      }
                      if (fieldKey === "winningSupplier") {
                        return (
                          <td key="winningSupplier" className="whitespace-nowrap px-3 py-2.5 font-semibold text-slate-900">
                            {row.winningSupplier ?? "—"}
                          </td>
                        );
                      }
                      if (fieldKey === "winningRate") {
                        return (
                          <td key="winningRate" className="whitespace-nowrap px-3 py-2.5 text-right font-mono font-semibold text-slate-800">
                            {row.winningRate !== null ? formatCurrency(row.winningRate) : "—"}
                          </td>
                        );
                      }
                      if (fieldKey === "buyerRate") {
                        return (
                          <td key="buyerRate" className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-slate-700">
                            {row.buyerRate !== null ? formatCurrency(row.buyerRate) : "—"}
                          </td>
                        );
                      }
                      return null;
                    })}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
