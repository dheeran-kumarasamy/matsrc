"use client";

import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { builderApiGet } from "@/lib/api";
import { formatCurrency } from "@/lib/currency";

type PreviewInvoiceRow = {
  id: string;
  invoiceNumber: string;
  invoiceDate: string;
  totalAmount: number;
  paymentStatus: string;
  orderRef: string | null;
  siteName: string;
};

type PreviewResponse = {
  count: number;
  totalAmount: number;
  maxLimit: number;
  sites: Array<{ id: string; name: string }>;
  invoices: PreviewInvoiceRow[];
};

function toYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export default function InvoiceZipExportPanel() {
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [siteId, setSiteId] = useState("all");
  const [paymentStatus, setPaymentStatus] = useState("ALL");

  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function buildParams(includePreview: boolean): string {
    const params = new URLSearchParams();
    if (includePreview) params.set("preview", "1");
    if (dateFrom) params.set("dateFrom", dateFrom);
    if (dateTo) params.set("dateTo", dateTo);
    if (siteId && siteId !== "all") params.set("siteId", siteId);
    if (paymentStatus !== "ALL") params.set("paymentStatus", paymentStatus);
    return params.toString();
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    builderApiGet<PreviewResponse>(`/invoices/export?${buildParams(true)}`)
      .then((res) => {
        if (!cancelled) setPreview(res);
      })
      .catch((err: any) => {
        if (!cancelled) setError(err?.message || "Failed to load matching invoices.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dateFrom, dateTo, siteId, paymentStatus]);

  function applyPreset(preset: "all" | "this-month" | "last-month" | "this-fy") {
    const now = new Date();
    if (preset === "all") {
      setDateFrom("");
      setDateTo("");
      return;
    }
    if (preset === "this-month") {
      setDateFrom(toYmd(new Date(now.getFullYear(), now.getMonth(), 1)));
      setDateTo(toYmd(now));
      return;
    }
    if (preset === "last-month") {
      const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const end = new Date(now.getFullYear(), now.getMonth(), 0);
      setDateFrom(toYmd(start));
      setDateTo(toYmd(end));
      return;
    }
    const fyStartYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
    setDateFrom(`${fyStartYear}-04-01`);
    setDateTo(toYmd(now));
  }

  async function handleDownloadZip() {
    setDownloading(true);
    setError(null);
    try {
      const response = await fetch(`/api/builder/invoices/export?${buildParams(false)}`, {
        method: "GET",
        cache: "no-store",
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || "Could not generate invoice ZIP.");
      }

      const blob = await response.blob();
      const disposition = response.headers.get("Content-Disposition") || "";
      const filenameMatch = disposition.match(/filename="([^"]+)"/);
      const fileName = filenameMatch ? filenameMatch[1] : "buildohub-invoices.zip";

      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setError(err?.message || "Failed to download ZIP archive.");
    } finally {
      setDownloading(false);
    }
  }

  const count = preview?.count ?? 0;
  const maxLimit = preview?.maxLimit ?? 200;
  const exceedsLimit = count > maxLimit;

  return (
    <div className="space-y-5">
      {/* Quick date presets */}
      <div className="flex flex-wrap gap-2">
        {[
          { key: "all", label: "All till date" },
          { key: "this-month", label: "This Month" },
          { key: "last-month", label: "Last Month" },
          { key: "this-fy", label: "This Financial Year" },
        ].map((preset) => (
          <button
            key={preset.key}
            type="button"
            onClick={() => applyPreset(preset.key as "all" | "this-month" | "last-month" | "this-fy")}
            className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-semibold text-slate-700 transition hover:border-slate-900 hover:text-slate-900"
          >
            {preset.label}
          </button>
        ))}
      </div>

      {/* Filters */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="space-y-1 text-xs font-semibold text-slate-600">
          <span>Invoice Date From</span>
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900"
          />
        </label>

        <label className="space-y-1 text-xs font-semibold text-slate-600">
          <span>Invoice Date To</span>
          <input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900"
          />
        </label>

        <label className="space-y-1 text-xs font-semibold text-slate-600">
          <span>Construction Site</span>
          <select
            value={siteId}
            onChange={(e) => setSiteId(e.target.value)}
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900"
          >
            <option value="all">All sites</option>
            <option value="unassigned">Unassigned</option>
            {(preview?.sites ?? []).map((site) => (
              <option key={site.id} value={site.id}>
                {site.name}
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1 text-xs font-semibold text-slate-600">
          <span>Payment Status</span>
          <select
            value={paymentStatus}
            onChange={(e) => setPaymentStatus(e.target.value)}
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900"
          >
            <option value="ALL">All statuses</option>
            <option value="PAID">Paid</option>
            <option value="PENDING_VERIFICATION">Pending Verification</option>
            <option value="PENDING">Pending Payment</option>
          </select>
        </label>
      </div>

      {/* Preview summary & CTA */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-slate-50 p-4">
        <div>
          {loading ? (
            <p className="text-sm font-medium text-slate-500">Checking matching invoices…</p>
          ) : (
            <>
              <p className="text-sm font-bold text-slate-900">
                {count} {count === 1 ? "invoice" : "invoices"} matched
                {count > 0 ? ` · ${formatCurrency(preview?.totalAmount ?? 0)}` : ""}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                {exceedsLimit
                  ? `Exceeds single ZIP cap (${maxLimit} files). Narrow the date range to download.`
                  : count > 0
                  ? "Each invoice is included as an individual GST PDF inside the .zip file."
                  : "Adjust your filters or wait until invoices are generated for your orders."}
              </p>
            </>
          )}
        </div>

        <button
          type="button"
          onClick={handleDownloadZip}
          disabled={loading || downloading || count === 0 || exceedsLimit}
          className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Download className="h-4 w-4" />
          {downloading ? "Preparing ZIP…" : "Download Invoices (.zip)"}
        </button>
      </div>

      {error ? <p className="text-xs font-semibold text-rose-600">{error}</p> : null}

      {/* Sample matched invoices list */}
      {!loading && (preview?.invoices.length ?? 0) > 0 ? (
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 font-semibold uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Invoice #</th>
                <th className="px-4 py-2.5">Date</th>
                <th className="px-4 py-2.5">Order Ref</th>
                <th className="px-4 py-2.5">Site</th>
                <th className="px-4 py-2.5">Payment</th>
                <th className="px-4 py-2.5 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {preview!.invoices.map((inv) => (
                <tr key={inv.id}>
                  <td className="px-4 py-2.5 font-mono font-bold text-slate-900">{inv.invoiceNumber}</td>
                  <td className="px-4 py-2.5 text-slate-600">
                    {new Date(inv.invoiceDate).toLocaleDateString("en-IN", {
                      day: "2-digit",
                      month: "short",
                      year: "numeric",
                    })}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-slate-600">{inv.orderRef ?? "—"}</td>
                  <td className="px-4 py-2.5 text-slate-600">{inv.siteName}</td>
                  <td className="px-4 py-2.5 text-slate-600">{inv.paymentStatus}</td>
                  <td className="px-4 py-2.5 text-right font-semibold text-slate-900">
                    {formatCurrency(inv.totalAmount)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {count > 50 ? (
            <p className="border-t border-slate-100 bg-slate-50 px-4 py-2 text-[11px] text-slate-500">
              Showing the most recent 50 of {count} matching invoices — all {count} PDFs will be included in the ZIP.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
