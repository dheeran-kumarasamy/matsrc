"use client";

import { useEffect, useRef, useState } from "react";
import { formatCurrency } from "@/lib/currency";

type MarginFieldKey =
  | "orderRef"
  | "orderDate"
  | "orderStatus"
  | "marginSource"
  | "invoiceNumber"
  | "supplierInvoiceNumber"
  | "buyerName"
  | "supplierName"
  | "buyerExclGst"
  | "supplierExclGst"
  | "marginExclGst"
  | "marginPctExclGst"
  | "buyerGst"
  | "supplierGst"
  | "gstDelta"
  | "buyerInclGst"
  | "supplierInclGst"
  | "marginInclGst"
  | "marginPctInclGst";

const MARGIN_FIELD_OPTIONS: Array<{
  key: MarginFieldKey;
  label: string;
  defaultEnabled: boolean;
  alignRight?: boolean;
}> = [
  { key: "orderRef", label: "Order Ref", defaultEnabled: true },
  { key: "orderDate", label: "Order Date", defaultEnabled: true },
  { key: "orderStatus", label: "Status", defaultEnabled: true },
  { key: "marginSource", label: "Basis", defaultEnabled: true },
  { key: "invoiceNumber", label: "Buyer Invoice #", defaultEnabled: true },
  { key: "supplierInvoiceNumber", label: "Supplier Invoice #", defaultEnabled: false },
  { key: "buyerName", label: "Buyer", defaultEnabled: true },
  { key: "supplierName", label: "Supplier", defaultEnabled: true },
  { key: "buyerExclGst", label: "Buyer Excl. GST", defaultEnabled: true, alignRight: true },
  { key: "supplierExclGst", label: "Supplier Excl. GST", defaultEnabled: true, alignRight: true },
  { key: "marginExclGst", label: "Margin Excl. GST", defaultEnabled: true, alignRight: true },
  { key: "marginPctExclGst", label: "Margin % (Excl.)", defaultEnabled: true, alignRight: true },
  { key: "buyerGst", label: "Buyer GST", defaultEnabled: false, alignRight: true },
  { key: "supplierGst", label: "Supplier GST", defaultEnabled: false, alignRight: true },
  { key: "gstDelta", label: "GST Delta", defaultEnabled: true, alignRight: true },
  { key: "buyerInclGst", label: "Buyer Incl. GST", defaultEnabled: true, alignRight: true },
  { key: "supplierInclGst", label: "Supplier Incl. GST", defaultEnabled: true, alignRight: true },
  { key: "marginInclGst", label: "Margin Incl. GST", defaultEnabled: true, alignRight: true },
  { key: "marginPctInclGst", label: "Margin % (Incl.)", defaultEnabled: true, alignRight: true },
];

const DEFAULT_FIELDS: MarginFieldKey[] = MARGIN_FIELD_OPTIONS.filter((f) => f.defaultEnabled).map(
  (f) => f.key
);
const ALL_FIELDS: MarginFieldKey[] = MARGIN_FIELD_OPTIONS.map((f) => f.key);

type OrderSummary = {
  id: string;
  orderRef: string;
  status: string;
  marginSource: "ACTUAL" | "ESTIMATED";
  createdAt: string;
  buyerName: string;
  supplierName: string;
  marginExclGst: number | null;
  marginInclGst: number | null;
};

type OrderMarginRow = {
  orderId: string;
  orderRef: string;
  orderDate: string;
  orderStatus: string;
  marginSource: "ACTUAL" | "ESTIMATED";
  usesLegacySupplierFallback: boolean;
  missingSupplierPricing: boolean;
  invoiceNumber: string | null;
  supplierInvoiceNumber: string | null;
  buyerName: string;
  supplierName: string;
  buyerExclGst: number | null;
  supplierExclGst: number | null;
  marginExclGst: number | null;
  marginPctExclGst: number | null;
  buyerGst: number | null;
  supplierGst: number | null;
  gstDelta: number | null;
  buyerInclGst: number | null;
  supplierInclGst: number | null;
  marginInclGst: number | null;
  marginPctInclGst: number | null;
};

type OrderMarginTotals = {
  totalOrdersCount: number;
  selectedOrdersCount: number;
  actualOrdersCount: number;
  estimatedOrdersCount: number;
  totalBuyerExclGst: number;
  totalSupplierExclGst: number;
  totalMarginExclGst: number;
  blendedMarginPctExclGst: number | null;
  gstOrdersCount: number;
  totalBuyerGst: number;
  totalSupplierGst: number;
  totalGstDelta: number;
  totalBuyerInclGst: number;
  totalSupplierInclGst: number;
  totalMarginInclGst: number;
  blendedMarginPctInclGst: number | null;
};

type PreviewResponse = {
  orders: OrderSummary[];
  rows: OrderMarginRow[];
  selectedFields: MarginFieldKey[];
  totals: OrderMarginTotals;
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

function fmtMoney(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return formatCurrency(value);
}

function fmtPct(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `${value.toFixed(2)}%`;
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

export function AdminOrderMarginReport() {
  const apiEndpoint = "/api/admin/reports/order-margins";

  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [statusFilter, setStatusFilter] = useState("ACTIVE");
  const [maskSupplier, setMaskSupplier] = useState(false);
  const [maskBuyer, setMaskBuyer] = useState(false);
  const [selectedFields, setSelectedFields] = useState<MarginFieldKey[]>(DEFAULT_FIELDS);

  const [selectedOrderIds, setSelectedOrderIds] = useState<string[] | null>(null);
  const lastFilterKeyRef = useRef<string>("");

  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [downloadingFormat, setDownloadingFormat] = useState<"csv" | "pdf" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const filterKey = `${dateFrom}|${dateTo}|${statusFilter}`;
  const orderedSelectedFields = MARGIN_FIELD_OPTIONS.map((f) => f.key).filter((k) =>
    selectedFields.includes(k)
  );

  function buildQuery(options: {
    includePreview: boolean;
    format?: "csv" | "pdf";
    orderIdsOverride?: string[] | null;
  }): string {
    const params = new URLSearchParams();
    if (options.includePreview) params.set("preview", "1");
    if (options.format) params.set("format", options.format);
    if (dateFrom) params.set("dateFrom", dateFrom);
    if (dateTo) params.set("dateTo", dateTo);
    if (statusFilter) params.set("status", statusFilter);
    if (maskSupplier) params.set("maskSupplier", "1");
    if (maskBuyer) params.set("maskBuyer", "1");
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
        if (!res.ok) throw new Error(data.error || "Failed to load order margins report.");
        return data as PreviewResponse;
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
          setError(err instanceof Error ? err.message : "Failed to load order margins report.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dateFrom, dateTo, statusFilter, maskSupplier, maskBuyer, selectedOrderIds, selectedFields]);

  const orders = preview?.orders ?? [];
  const rows = preview?.rows ?? [];
  const totals = preview?.totals;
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

  function toggleField(fieldKey: MarginFieldKey) {
    if (selectedFields.includes(fieldKey)) {
      setSelectedFields(selectedFields.filter((f) => f !== fieldKey));
    } else {
      setSelectedFields([...selectedFields, fieldKey]);
    }
  }

  async function handleDownload(format: "csv" | "pdf") {
    setDownloadingFormat(format);
    setError(null);
    try {
      await triggerFileDownload(
        `${apiEndpoint}?${buildQuery({ includePreview: false, format })}`,
        `order-margins-report.${format}`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : `Failed to export ${format.toUpperCase()} report.`);
    } finally {
      setDownloadingFormat(null);
    }
  }

  const canDownload =
    !loading && downloadingFormat === null && rows.length > 0 && orderedSelectedFields.length > 0;

  return (
    <section className="panel space-y-5 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-extrabold text-slate-950">Order Margin Report (Excl. &amp; Incl. GST)</h2>
          <p className="text-xs text-slate-500">
            Per-order profitability showing Buyer Invoice vs. Supplier Payable both excluding GST and including GST.
            Invoiced orders use <span className="font-semibold text-slate-700">Actual</span> figures; pre-invoice orders show{" "}
            <span className="font-semibold text-slate-700">Estimated</span> figures from frozen order pricing.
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

      {/* Filters */}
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
            <option value="ACTIVE">All Non-Cancelled Orders</option>
            <option value="ALL">All Orders (incl. Cancelled)</option>
            <option value="DELIVERED">Delivered</option>
            <option value="PROCESSING">Processing</option>
            <option value="DISPATCHED">Dispatched</option>
            <option value="OUT_FOR_DELIVERY">Out for Delivery</option>
            <option value="PLACED">Placed (Enquiry)</option>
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

      {/* Masking Toggles */}
      <div className="flex flex-wrap items-center gap-6 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-xs">
        <label className="inline-flex cursor-pointer items-center gap-2 font-semibold text-slate-800">
          <input
            type="checkbox"
            checked={maskSupplier}
            onChange={(e) => setMaskSupplier(e.target.checked)}
            className="h-4 w-4 rounded border-slate-300 text-slate-900"
          />
          Mask Supplier Names
        </label>
        <label className="inline-flex cursor-pointer items-center gap-2 font-semibold text-slate-800">
          <input
            type="checkbox"
            checked={maskBuyer}
            onChange={(e) => setMaskBuyer(e.target.checked)}
            className="h-4 w-4 rounded border-slate-300 text-slate-900"
          />
          Mask Buyer Names
        </label>
      </div>

      {/* Customisable Fields */}
      <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
            Customise Fields ({orderedSelectedFields.length} of {MARGIN_FIELD_OPTIONS.length} selected)
          </h3>
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => setSelectedFields(DEFAULT_FIELDS)}
              className="rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
            >
              Default Fields
            </button>
            <button
              type="button"
              onClick={() => setSelectedFields(ALL_FIELDS)}
              className="rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
            >
              Select All
            </button>
          </div>
        </div>
        <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-4 lg:grid-cols-5">
          {MARGIN_FIELD_OPTIONS.map((field) => {
            const checked = selectedFieldSet.has(field.key);
            return (
              <label
                key={field.key}
                className={`inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-xs transition ${
                  checked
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
      </div>

      {error ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs font-medium text-rose-700">
          {error}
        </div>
      ) : null}

      {/* Summary KPI Cards */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4">
          <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-800">Total Margin (Excl. GST)</p>
          <p className="mt-1 text-xl font-extrabold text-emerald-950">
            {fmtMoney(totals?.totalMarginExclGst ?? 0)}
          </p>
          <p className="mt-0.5 text-[11px] font-medium text-emerald-700">
            Blended: {fmtPct(totals?.blendedMarginPctExclGst)} · Rev {fmtMoney(totals?.totalBuyerExclGst ?? 0)}
          </p>
        </div>
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4">
          <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-800">Total Margin (Incl. GST)</p>
          <p className="mt-1 text-xl font-extrabold text-emerald-950">
            {fmtMoney(totals?.totalMarginInclGst ?? 0)}
          </p>
          <p className="mt-0.5 text-[11px] font-medium text-emerald-700">
            Blended: {fmtPct(totals?.blendedMarginPctInclGst)} · Rev {fmtMoney(totals?.totalBuyerInclGst ?? 0)}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">GST Delta (Out − In)</p>
          <p className="mt-1 text-xl font-extrabold text-slate-950">
            {fmtMoney(totals?.totalGstDelta ?? 0)}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            {totals?.gstOrdersCount ?? 0} order(s) with GST data
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Selected Orders</p>
          <p className="mt-1 text-xl font-extrabold text-slate-950">{totals?.selectedOrdersCount ?? 0}</p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            {totals?.actualOrdersCount ?? 0} Actual · {totals?.estimatedOrdersCount ?? 0} Estimated
          </p>
        </div>
      </div>

      {/* Order Picker */}
      <div className="space-y-2 rounded-xl border border-slate-200 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
            Select Orders ({totals?.selectedOrdersCount ?? 0} of {orders.length} selected)
          </h3>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setSelectedOrderIds(orders.map((o) => o.id))}
              disabled={orders.length === 0}
              className="rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Select All
            </button>
            <button
              type="button"
              onClick={() => setSelectedOrderIds([])}
              disabled={selectedSet.size === 0}
              className="rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Clear
            </button>
          </div>
        </div>
        <div className="max-h-48 overflow-y-auto rounded-lg border border-slate-100">
          <table className="min-w-full text-xs">
            <thead className="sticky top-0 bg-slate-50 text-left text-[11px] font-semibold text-slate-500">
              <tr>
                <th className="w-10 px-3 py-2">Pick</th>
                <th className="px-3 py-2">Order Ref</th>
                <th className="px-3 py-2">Date</th>
                <th className="px-3 py-2">Basis</th>
                <th className="px-3 py-2">Buyer</th>
                <th className="px-3 py-2 text-right">Margin Excl.</th>
                <th className="px-3 py-2 text-right">Margin Incl.</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {orders.map((o) => (
                <tr
                  key={o.id}
                  onClick={() => toggleOrder(o.id)}
                  className={`cursor-pointer hover:bg-slate-50 ${selectedSet.has(o.id) ? "bg-emerald-50/40" : ""}`}
                >
                  <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      checked={selectedSet.has(o.id)}
                      onChange={() => toggleOrder(o.id)}
                      aria-label={`Select order ${o.orderRef}`}
                      className="h-4 w-4 rounded border-slate-300 text-slate-900"
                    />
                  </td>
                  <td className="px-3 py-2 font-mono font-bold text-slate-900">{o.orderRef}</td>
                  <td className="px-3 py-2 text-slate-600">{formatDateDisplay(o.createdAt)}</td>
                  <td className="px-3 py-2">
                    <span
                      className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                        o.marginSource === "ACTUAL"
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-amber-100 text-amber-800"
                      }`}
                    >
                      {o.marginSource}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-slate-800">{o.buyerName}</td>
                  <td className="px-3 py-2 text-right font-semibold text-slate-900">{fmtMoney(o.marginExclGst)}</td>
                  <td className="px-3 py-2 text-right font-semibold text-slate-900">{fmtMoney(o.marginInclGst)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Main Margin Table */}
      {orderedSelectedFields.length > 0 ? (
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="min-w-full text-xs">
            <thead className="bg-slate-50 text-left text-[11px] font-bold uppercase tracking-wider text-slate-500">
              <tr>
                {orderedSelectedFields.map((fieldKey) => {
                  const meta = MARGIN_FIELD_OPTIONS.find((f) => f.key === fieldKey);
                  return (
                    <th
                      key={fieldKey}
                      className={`whitespace-nowrap px-3 py-3 ${meta?.alignRight ? "text-right" : ""}`}
                    >
                      {meta?.label ?? fieldKey}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={orderedSelectedFields.length} className="px-4 py-8 text-center text-slate-500">
                    Loading order margins…
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={orderedSelectedFields.length} className="px-4 py-8 text-center text-slate-500">
                    No orders match the current selection.
                  </td>
                </tr>
              ) : (
                rows.map((row) => (
                  <tr key={row.orderId} className="hover:bg-slate-50/70">
                    {orderedSelectedFields.map((fieldKey) => {
                      switch (fieldKey) {
                        case "orderRef":
                          return (
                            <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5 font-mono font-bold text-slate-900">
                              {row.orderRef}
                            </td>
                          );
                        case "orderDate":
                          return (
                            <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5 text-slate-600">
                              {formatDateDisplay(row.orderDate)}
                            </td>
                          );
                        case "orderStatus":
                          return (
                            <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5">
                              <span className="rounded bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-700">
                                {row.orderStatus}
                              </span>
                            </td>
                          );
                        case "marginSource":
                          return (
                            <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5">
                              <span
                                className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                                  row.marginSource === "ACTUAL"
                                    ? "bg-emerald-100 text-emerald-800"
                                    : "bg-amber-100 text-amber-800"
                                }`}
                                title={
                                  row.usesLegacySupplierFallback
                                    ? "Legacy confirmed supplier invoice (uses confirmed* totals)"
                                    : row.missingSupplierPricing
                                      ? "Some line items lacked supplierUnitPrice"
                                      : undefined
                                }
                              >
                                {row.marginSource === "ACTUAL"
                                  ? row.usesLegacySupplierFallback
                                    ? "Actual*"
                                    : "Actual"
                                  : "Estimated"}
                              </span>
                            </td>
                          );
                        case "invoiceNumber":
                          return (
                            <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5 font-mono text-slate-700">
                              {row.invoiceNumber ?? "—"}
                            </td>
                          );
                        case "supplierInvoiceNumber":
                          return (
                            <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5 font-mono text-slate-700">
                              {row.supplierInvoiceNumber ?? "—"}
                            </td>
                          );
                        case "buyerName":
                          return (
                            <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5 text-slate-800">
                              {row.buyerName}
                            </td>
                          );
                        case "supplierName":
                          return (
                            <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5 text-slate-800">
                              {row.supplierName}
                            </td>
                          );
                        case "buyerExclGst":
                          return (
                            <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5 text-right text-slate-800">
                              {fmtMoney(row.buyerExclGst)}
                            </td>
                          );
                        case "supplierExclGst":
                          return (
                            <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5 text-right text-slate-700">
                              {fmtMoney(row.supplierExclGst)}
                            </td>
                          );
                        case "marginExclGst":
                          return (
                            <td
                              key={fieldKey}
                              className={`whitespace-nowrap bg-emerald-50/50 px-3 py-2.5 text-right font-bold ${
                                (row.marginExclGst ?? 0) < 0 ? "text-rose-700" : "text-emerald-800"
                              }`}
                            >
                              {fmtMoney(row.marginExclGst)}
                            </td>
                          );
                        case "marginPctExclGst":
                          return (
                            <td key={fieldKey} className="whitespace-nowrap bg-emerald-50/50 px-3 py-2.5 text-right font-semibold text-emerald-800">
                              {fmtPct(row.marginPctExclGst)}
                            </td>
                          );
                        case "buyerGst":
                          return (
                            <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5 text-right text-slate-700">
                              {fmtMoney(row.buyerGst)}
                            </td>
                          );
                        case "supplierGst":
                          return (
                            <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5 text-right text-slate-700">
                              {fmtMoney(row.supplierGst)}
                            </td>
                          );
                        case "gstDelta":
                          return (
                            <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5 text-right text-slate-700">
                              {fmtMoney(row.gstDelta)}
                            </td>
                          );
                        case "buyerInclGst":
                          return (
                            <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5 text-right text-slate-800">
                              {fmtMoney(row.buyerInclGst)}
                            </td>
                          );
                        case "supplierInclGst":
                          return (
                            <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5 text-right text-slate-700">
                              {fmtMoney(row.supplierInclGst)}
                            </td>
                          );
                        case "marginInclGst":
                          return (
                            <td
                              key={fieldKey}
                              className={`whitespace-nowrap bg-emerald-50/50 px-3 py-2.5 text-right font-bold ${
                                (row.marginInclGst ?? 0) < 0 ? "text-rose-700" : "text-emerald-800"
                              }`}
                            >
                              {fmtMoney(row.marginInclGst)}
                            </td>
                          );
                        case "marginPctInclGst":
                          return (
                            <td key={fieldKey} className="whitespace-nowrap bg-emerald-50/50 px-3 py-2.5 text-right font-semibold text-emerald-800">
                              {fmtPct(row.marginPctInclGst)}
                            </td>
                          );
                      }
                    })}
                  </tr>
                ))
              )}
            </tbody>
            {!loading && rows.length > 0 && totals ? (
              <tfoot className="border-t-2 border-slate-300 bg-slate-100 font-bold text-slate-950">
                <tr>
                  {orderedSelectedFields.map((fieldKey, idx) => {
                    if (idx === 0) {
                      return (
                        <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5">
                          TOTAL ({totals.selectedOrdersCount})
                        </td>
                      );
                    }
                    switch (fieldKey) {
                      case "buyerExclGst":
                        return <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5 text-right">{fmtMoney(totals.totalBuyerExclGst)}</td>;
                      case "supplierExclGst":
                        return <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5 text-right">{fmtMoney(totals.totalSupplierExclGst)}</td>;
                      case "marginExclGst":
                        return <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5 text-right text-emerald-800">{fmtMoney(totals.totalMarginExclGst)}</td>;
                      case "marginPctExclGst":
                        return <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5 text-right text-emerald-800">{fmtPct(totals.blendedMarginPctExclGst)}</td>;
                      case "buyerGst":
                        return <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5 text-right">{fmtMoney(totals.totalBuyerGst)}</td>;
                      case "supplierGst":
                        return <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5 text-right">{fmtMoney(totals.totalSupplierGst)}</td>;
                      case "gstDelta":
                        return <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5 text-right">{fmtMoney(totals.totalGstDelta)}</td>;
                      case "buyerInclGst":
                        return <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5 text-right">{fmtMoney(totals.totalBuyerInclGst)}</td>;
                      case "supplierInclGst":
                        return <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5 text-right">{fmtMoney(totals.totalSupplierInclGst)}</td>;
                      case "marginInclGst":
                        return <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5 text-right text-emerald-800">{fmtMoney(totals.totalMarginInclGst)}</td>;
                      case "marginPctInclGst":
                        return <td key={fieldKey} className="whitespace-nowrap px-3 py-2.5 text-right text-emerald-800">{fmtPct(totals.blendedMarginPctInclGst)}</td>;
                      default:
                        return <td key={fieldKey} className="px-3 py-2.5" />;
                    }
                  })}
                </tr>
              </tfoot>
            ) : null}
          </table>
        </div>
      ) : null}

      {rows.some((r) => r.usesLegacySupplierFallback) ? (
        <p className="text-[11px] text-slate-500">
          * <strong>Actual*</strong> indicates a legacy confirmed supplier invoice where separate supplier-payable fields were not recorded; <code>confirmed*</code> figures are used as fallback.
        </p>
      ) : null}
    </section>
  );
}

