"use client";

import { useEffect, useState } from "react";
import { formatCurrency } from "@/lib/currency";

type FilterOption = { id: string; label: string };

type BuyerPreviewRow = {
  id: string;
  invoiceNumber: string;
  invoiceDate: string;
  totalAmount: number;
  paymentStatus: string;
  orderRef: string | null;
  buyerName: string;
  supplierName: string;
};

type BuyerPreviewResponse = {
  count: number;
  totalAmount: number;
  maxLimit: number;
  buyers: FilterOption[];
  suppliers: FilterOption[];
  invoices: BuyerPreviewRow[];
};

type SupplierPreviewRow = {
  id: string;
  supplierInvoiceNumber: string | null;
  fileName: string;
  effectiveDate: string;
  invoiceStatus: string;
  settlementStatus: "PAID" | "PARTIALLY_PAID" | "UNPAID" | "NOT_CONFIRMED";
  confirmedTotalAmount: number | null;
  amountPaid: number;
  orderRef: string | null;
  supplierName: string;
};

type SupplierPreviewResponse = {
  count: number;
  totalPayable: number;
  totalPaid: number;
  maxLimit: number;
  suppliers: FilterOption[];
  invoices: SupplierPreviewRow[];
};

const SETTLEMENT_LABELS: Record<SupplierPreviewRow["settlementStatus"], { label: string; cls: string }> = {
  PAID: { label: "Settled (Paid)", cls: "bg-emerald-100 text-emerald-800" },
  PARTIALLY_PAID: { label: "Partially Paid", cls: "bg-amber-100 text-amber-800" },
  UNPAID: { label: "Confirmed · Unpaid", cls: "bg-rose-100 text-rose-800" },
  NOT_CONFIRMED: { label: "Pending Confirmation", cls: "bg-slate-100 text-slate-700" },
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

async function triggerZipDownload(url: string, fallbackName: string): Promise<void> {
  const res = await fetch(url, { method: "GET", cache: "no-store" });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || "Failed to generate ZIP archive.");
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

export function AdminInvoiceExportConsole() {
  const [activeTab, setActiveTab] = useState<"buyer" | "supplier">("buyer");

  // Buyer invoice filters
  const [buyerId, setBuyerId] = useState("ALL");
  const [buyerSupplierId, setBuyerSupplierId] = useState("ALL");
  const [buyerDateFrom, setBuyerDateFrom] = useState("");
  const [buyerDateTo, setBuyerDateTo] = useState("");
  const [buyerPaymentStatus, setBuyerPaymentStatus] = useState("ALL");
  const [buyerPreview, setBuyerPreview] = useState<BuyerPreviewResponse | null>(null);
  const [buyerLoading, setBuyerLoading] = useState(true);
  const [buyerDownloading, setBuyerDownloading] = useState(false);
  const [buyerError, setBuyerError] = useState<string | null>(null);

  // Supplier uploaded invoice filters
  const [supplierId, setSupplierId] = useState("ALL");
  const [supplierDateFrom, setSupplierDateFrom] = useState("");
  const [supplierDateTo, setSupplierDateTo] = useState("");
  const [settlementStatus, setSettlementStatus] = useState("ALL");
  const [supplierPreview, setSupplierPreview] = useState<SupplierPreviewResponse | null>(null);
  const [supplierLoading, setSupplierLoading] = useState(true);
  const [supplierDownloading, setSupplierDownloading] = useState(false);
  const [supplierError, setSupplierError] = useState<string | null>(null);

  function buildBuyerQuery(includePreview: boolean): string {
    const params = new URLSearchParams();
    if (includePreview) params.set("preview", "1");
    if (buyerId !== "ALL") params.set("buyerId", buyerId);
    if (buyerSupplierId !== "ALL") params.set("supplierId", buyerSupplierId);
    if (buyerDateFrom) params.set("dateFrom", buyerDateFrom);
    if (buyerDateTo) params.set("dateTo", buyerDateTo);
    if (buyerPaymentStatus !== "ALL") params.set("paymentStatus", buyerPaymentStatus);
    return params.toString();
  }

  function buildSupplierQuery(includePreview: boolean): string {
    const params = new URLSearchParams();
    if (includePreview) params.set("preview", "1");
    if (supplierId !== "ALL") params.set("supplierId", supplierId);
    if (supplierDateFrom) params.set("dateFrom", supplierDateFrom);
    if (supplierDateTo) params.set("dateTo", supplierDateTo);
    if (settlementStatus !== "ALL") params.set("settlementStatus", settlementStatus);
    return params.toString();
  }

  useEffect(() => {
    let cancelled = false;
    setBuyerLoading(true);
    setBuyerError(null);
    fetch(`/api/admin/reports/buyer-invoices?${buildBuyerQuery(true)}`, { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Failed to load buyer invoices.");
        return data as BuyerPreviewResponse;
      })
      .then((data) => {
        if (!cancelled) setBuyerPreview(data);
      })
      .catch((err: any) => {
        if (!cancelled) setBuyerError(err?.message || "Failed to load buyer invoices.");
      })
      .finally(() => {
        if (!cancelled) setBuyerLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buyerId, buyerSupplierId, buyerDateFrom, buyerDateTo, buyerPaymentStatus]);

  useEffect(() => {
    let cancelled = false;
    setSupplierLoading(true);
    setSupplierError(null);
    fetch(`/api/admin/reports/supplier-invoices?${buildSupplierQuery(true)}`, { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Failed to load supplier invoices.");
        return data as SupplierPreviewResponse;
      })
      .then((data) => {
        if (!cancelled) setSupplierPreview(data);
      })
      .catch((err: any) => {
        if (!cancelled) setSupplierError(err?.message || "Failed to load supplier invoices.");
      })
      .finally(() => {
        if (!cancelled) setSupplierLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supplierId, supplierDateFrom, supplierDateTo, settlementStatus]);

  async function handleDownloadBuyerZip() {
    setBuyerDownloading(true);
    setBuyerError(null);
    try {
      await triggerZipDownload(`/api/admin/reports/buyer-invoices?${buildBuyerQuery(false)}`, "buildohub-buyer-invoices.zip");
    } catch (err: any) {
      setBuyerError(err?.message || "Failed to export buyer invoices ZIP.");
    } finally {
      setBuyerDownloading(false);
    }
  }

  async function handleDownloadSupplierZip() {
    setSupplierDownloading(true);
    setSupplierError(null);
    try {
      await triggerZipDownload(
        `/api/admin/reports/supplier-invoices?${buildSupplierQuery(false)}`,
        "buildohub-supplier-invoices.zip"
      );
    } catch (err: any) {
      setSupplierError(err?.message || "Failed to export supplier invoices ZIP.");
    } finally {
      setSupplierDownloading(false);
    }
  }

  const buyerCount = buyerPreview?.count ?? 0;
  const buyerMax = buyerPreview?.maxLimit ?? 200;
  const buyerExceedsLimit = buyerCount > buyerMax;

  const supplierCount = supplierPreview?.count ?? 0;
  const supplierMax = supplierPreview?.maxLimit ?? 200;
  const supplierExceedsLimit = supplierCount > supplierMax;

  return (
    <div className="space-y-4">
      {/* Mode selector tabs */}
      <div className="panel flex flex-wrap gap-2 p-3">
        <button
          type="button"
          onClick={() => setActiveTab("buyer")}
          className={`rounded-lg px-4 py-2 text-xs font-bold transition ${
            activeTab === "buyer" ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"
          }`}
        >
          Buyer Invoices (Generated PDFs · ZIP)
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("supplier")}
          className={`rounded-lg px-4 py-2 text-xs font-bold transition ${
            activeTab === "supplier" ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"
          }`}
        >
          Supplier-Uploaded Invoices (Original Files · ZIP)
        </button>
      </div>

      {activeTab === "buyer" ? (
        <section className="panel space-y-5 p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-extrabold text-slate-950">Buyer Invoices Bulk Download</h2>
              <p className="text-xs text-slate-500">
                Download BuildOHub-generated buyer GST tax invoice PDFs bundled as a ZIP file.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {[
                { key: "all", label: "All till date" },
                { key: "this-month", label: "This Month" },
                { key: "last-month", label: "Last Month" },
                { key: "this-fy", label: "This FY" },
              ].map((preset) => (
                <button
                  key={preset.key}
                  type="button"
                  onClick={() => {
                    const range = getPresetRange(preset.key as "all" | "this-month" | "last-month" | "this-fy");
                    setBuyerDateFrom(range.from);
                    setBuyerDateTo(range.to);
                  }}
                  className="rounded-full border border-slate-300 bg-white px-3 py-1 text-xs font-semibold text-slate-700 hover:border-slate-900 hover:text-slate-950"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <label className="space-y-1 text-xs font-semibold text-slate-600">
              <span>Buyer</span>
              <select
                value={buyerId}
                onChange={(e) => setBuyerId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                <option value="ALL">All Buyers</option>
                {(buyerPreview?.buyers ?? []).map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-xs font-semibold text-slate-600">
              <span>Supplier</span>
              <select
                value={buyerSupplierId}
                onChange={(e) => setBuyerSupplierId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                <option value="ALL">All Suppliers</option>
                {(buyerPreview?.suppliers ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-xs font-semibold text-slate-600">
              <span>Date From</span>
              <input
                type="date"
                value={buyerDateFrom}
                onChange={(e) => setBuyerDateFrom(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              />
            </label>

            <label className="space-y-1 text-xs font-semibold text-slate-600">
              <span>Date To</span>
              <input
                type="date"
                value={buyerDateTo}
                onChange={(e) => setBuyerDateTo(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              />
            </label>

            <label className="space-y-1 text-xs font-semibold text-slate-600">
              <span>Payment Status</span>
              <select
                value={buyerPaymentStatus}
                onChange={(e) => setBuyerPaymentStatus(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                <option value="ALL">All Statuses</option>
                <option value="PAID">Paid</option>
                <option value="PENDING_VERIFICATION">Pending Verification</option>
                <option value="PENDING">Pending</option>
                <option value="FAILED">Failed</option>
                <option value="REFUNDED">Refunded</option>
              </select>
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
            <div>
              {buyerLoading ? (
                <p className="text-sm font-medium text-slate-500">Checking matching buyer invoices…</p>
              ) : (
                <>
                  <p className="text-sm font-bold text-slate-950">
                    {buyerCount} buyer {buyerCount === 1 ? "invoice" : "invoices"} matched
                    {buyerCount > 0 ? ` · ${formatCurrency(buyerPreview?.totalAmount ?? 0)}` : ""}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {buyerExceedsLimit
                      ? `Exceeds single ZIP cap (${buyerMax}). Narrow your filters before downloading.`
                      : "Includes each generated GST tax invoice PDF."}
                  </p>
                </>
              )}
            </div>
            <button
              type="button"
              onClick={handleDownloadBuyerZip}
              disabled={buyerLoading || buyerDownloading || buyerCount === 0 || buyerExceedsLimit}
              className="rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {buyerDownloading ? "Preparing ZIP…" : "Download Buyer Invoices (.zip)"}
            </button>
          </div>

          {buyerError ? <p className="text-xs font-semibold text-rose-600">{buyerError}</p> : null}

          {!buyerLoading && (buyerPreview?.invoices.length ?? 0) > 0 ? (
            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Invoice #</th>
                    <th className="px-4 py-3">Date</th>
                    <th className="px-4 py-3">Order Ref</th>
                    <th className="px-4 py-3">Buyer</th>
                    <th className="px-4 py-3">Supplier</th>
                    <th className="px-4 py-3">Payment</th>
                    <th className="px-4 py-3 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {buyerPreview!.invoices.map((inv) => (
                    <tr key={inv.id}>
                      <td className="px-4 py-3 font-mono font-bold text-slate-950">{inv.invoiceNumber}</td>
                      <td className="px-4 py-3 text-slate-600">
                        {new Date(inv.invoiceDate).toLocaleDateString("en-IN", {
                          day: "2-digit",
                          month: "short",
                          year: "numeric",
                        })}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-600">{inv.orderRef ?? "—"}</td>
                      <td className="px-4 py-3 font-medium text-slate-800">{inv.buyerName}</td>
                      <td className="px-4 py-3 text-slate-600">{inv.supplierName}</td>
                      <td className="px-4 py-3 text-slate-600">{inv.paymentStatus}</td>
                      <td className="px-4 py-3 text-right font-semibold text-slate-950">
                        {formatCurrency(inv.totalAmount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>
      ) : (
        <section className="panel space-y-5 p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-extrabold text-slate-950">Supplier-Uploaded Invoices Bulk Download</h2>
              <p className="text-xs text-slate-500">
                Download original invoice files uploaded by suppliers as a ZIP archive. Date range filters on Supplier
                Invoice Date (falling back to Upload Date when blank).
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {[
                { key: "all", label: "All till date" },
                { key: "this-month", label: "This Month" },
                { key: "last-month", label: "Last Month" },
                { key: "this-fy", label: "This FY" },
              ].map((preset) => (
                <button
                  key={preset.key}
                  type="button"
                  onClick={() => {
                    const range = getPresetRange(preset.key as "all" | "this-month" | "last-month" | "this-fy");
                    setSupplierDateFrom(range.from);
                    setSupplierDateTo(range.to);
                  }}
                  className="rounded-full border border-slate-300 bg-white px-3 py-1 text-xs font-semibold text-slate-700 hover:border-slate-900 hover:text-slate-950"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="space-y-1 text-xs font-semibold text-slate-600">
              <span>Supplier</span>
              <select
                value={supplierId}
                onChange={(e) => setSupplierId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                <option value="ALL">All Suppliers</option>
                {(supplierPreview?.suppliers ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-xs font-semibold text-slate-600">
              <span>Invoice Date From</span>
              <input
                type="date"
                value={supplierDateFrom}
                onChange={(e) => setSupplierDateFrom(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              />
            </label>

            <label className="space-y-1 text-xs font-semibold text-slate-600">
              <span>Invoice Date To</span>
              <input
                type="date"
                value={supplierDateTo}
                onChange={(e) => setSupplierDateTo(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              />
            </label>

            <label className="space-y-1 text-xs font-semibold text-slate-600">
              <span>Payment Settlement Status</span>
              <select
                value={settlementStatus}
                onChange={(e) => setSettlementStatus(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                <option value="ALL">All Settlement Statuses</option>
                <option value="PAID">Settled (Paid)</option>
                <option value="PARTIALLY_PAID">Partially Paid</option>
                <option value="UNPAID">Confirmed · Unpaid</option>
                <option value="NOT_CONFIRMED">Pending Confirmation / Rejected</option>
              </select>
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
            <div>
              {supplierLoading ? (
                <p className="text-sm font-medium text-slate-500">Checking matching supplier invoices…</p>
              ) : (
                <>
                  <p className="text-sm font-bold text-slate-950">
                    {supplierCount} supplier {supplierCount === 1 ? "invoice" : "invoices"} matched
                    {supplierCount > 0
                      ? ` · Payable ${formatCurrency(supplierPreview?.totalPayable ?? 0)} · Settled ${formatCurrency(supplierPreview?.totalPaid ?? 0)}`
                      : ""}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {supplierExceedsLimit
                      ? `Exceeds single ZIP cap (${supplierMax}). Narrow your supplier or date range filter.`
                      : "Packages the exact original file uploaded by each supplier."}
                  </p>
                </>
              )}
            </div>
            <button
              type="button"
              onClick={handleDownloadSupplierZip}
              disabled={supplierLoading || supplierDownloading || supplierCount === 0 || supplierExceedsLimit}
              className="rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {supplierDownloading ? "Preparing ZIP…" : "Download Supplier Invoices (.zip)"}
            </button>
          </div>

          {supplierError ? <p className="text-xs font-semibold text-rose-600">{supplierError}</p> : null}

          {!supplierLoading && (supplierPreview?.invoices.length ?? 0) > 0 ? (
            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Supplier</th>
                    <th className="px-4 py-3">Supplier Inv #</th>
                    <th className="px-4 py-3">Invoice / Upload Date</th>
                    <th className="px-4 py-3">Order Ref</th>
                    <th className="px-4 py-3">Settlement</th>
                    <th className="px-4 py-3 text-right">Payable</th>
                    <th className="px-4 py-3 text-right">Paid</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {supplierPreview!.invoices.map((inv) => {
                    const badge = SETTLEMENT_LABELS[inv.settlementStatus];
                    return (
                      <tr key={inv.id}>
                        <td className="px-4 py-3 font-medium text-slate-800">{inv.supplierName}</td>
                        <td className="px-4 py-3 font-mono text-slate-700">
                          {inv.supplierInvoiceNumber || inv.fileName}
                        </td>
                        <td className="px-4 py-3 text-slate-600">
                          {new Date(inv.effectiveDate).toLocaleDateString("en-IN", {
                            day: "2-digit",
                            month: "short",
                            year: "numeric",
                          })}
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-600">{inv.orderRef ?? "—"}</td>
                        <td className="px-4 py-3">
                          <span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-bold ${badge.cls}`}>
                            {badge.label}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right font-semibold text-slate-900">
                          {inv.confirmedTotalAmount !== null ? formatCurrency(inv.confirmedTotalAmount) : "—"}
                        </td>
                        <td className="px-4 py-3 text-right font-semibold text-emerald-700">
                          {formatCurrency(inv.amountPaid)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>
      )}
    </div>
  );
}
