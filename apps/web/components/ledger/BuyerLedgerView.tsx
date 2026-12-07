"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Download, FileSpreadsheet, FileText } from "lucide-react";
import { builderApiGet } from "@/lib/api";
import { formatCurrency } from "@/lib/currency";
import type { BuyerLedgerOrderRow, BuyerLedgerResponse } from "@/lib/buyer-ledger";

const PAYMENT_STATE_BADGE: Record<BuyerLedgerOrderRow["paymentState"], { label: string; className: string }> = {
  PAID: { label: "Paid", className: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  PARTIAL: { label: "Partially Paid", className: "bg-sky-50 text-sky-700 border-sky-200" },
  PENDING_VERIFICATION: { label: "Proof Pending", className: "bg-amber-50 text-amber-800 border-amber-200" },
  UNPAID: { label: "Unpaid", className: "bg-rose-50 text-rose-700 border-rose-200" },
  UNCONFIRMED: { label: "Enquiry (Unconfirmed)", className: "bg-slate-100 text-slate-600 border-slate-200" },
  CANCELLED: { label: "Cancelled", className: "bg-slate-100 text-slate-500 border-slate-200" },
};

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function buildQueryString(params: {
  siteId: string;
  dateFrom: string;
  dateTo: string;
  paymentStatus: string;
  search: string;
  includeUnconfirmed: boolean;
}): string {
  const qs = new URLSearchParams();
  if (params.siteId && params.siteId !== "all") qs.set("siteId", params.siteId);
  if (params.dateFrom) qs.set("dateFrom", params.dateFrom);
  if (params.dateTo) qs.set("dateTo", params.dateTo);
  if (params.paymentStatus && params.paymentStatus !== "all") qs.set("paymentStatus", params.paymentStatus);
  if (params.search.trim()) qs.set("search", params.search.trim());
  if (params.includeUnconfirmed) qs.set("includeUnconfirmed", "true");
  return qs.toString();
}

export default function BuyerLedgerView() {
  const [ledger, setLedger] = useState<BuyerLedgerResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<"orders" | "statement">("orders");
  const [statementNewestFirst, setStatementNewestFirst] = useState(true);
  const [expandedOrderIds, setExpandedOrderIds] = useState<Record<string, boolean>>({});

  const [siteId, setSiteId] = useState("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [paymentStatus, setPaymentStatus] = useState("all");
  const [search, setSearch] = useState("");
  const [includeUnconfirmed, setIncludeUnconfirmed] = useState(false);

  const queryString = useMemo(
    () =>
      buildQueryString({
        siteId,
        dateFrom,
        dateTo,
        paymentStatus,
        search,
        includeUnconfirmed,
      }),
    [siteId, dateFrom, dateTo, paymentStatus, search, includeUnconfirmed],
  );

  const loadLedger = useCallback(async (qs: string) => {
    setLoading(true);
    setError(null);
    try {
      const path = qs ? `/ledger?${qs}` : "/ledger";
      const data = await builderApiGet<BuyerLedgerResponse>(path);
      setLedger(data);
    } catch {
      setError("Could not load your account ledger. Please try again.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadLedger(queryString);
  }, [loadLedger, queryString]);

  const toggleExpand = (orderId: string) => {
    setExpandedOrderIds((prev) => ({ ...prev, [orderId]: !prev[orderId] }));
  };

  const resetFilters = () => {
    setSiteId("all");
    setDateFrom("");
    setDateTo("");
    setPaymentStatus("all");
    setSearch("");
    setIncludeUnconfirmed(false);
  };

  const exportCsvUrl = `/api/builder/ledger/export?format=csv${queryString ? `&${queryString}` : ""}`;
  const exportPdfUrl = `/api/builder/ledger/export?format=pdf${queryString ? `&${queryString}` : ""}`;

  const statementRows = useMemo(() => {
    if (!ledger) return [];
    return statementNewestFirst ? [...ledger.statement].reverse() : ledger.statement;
  }, [ledger, statementNewestFirst]);

  return (
    <div className="posh-body mx-auto max-w-6xl space-y-6">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="posh-eyebrow">Buildohub Finance</p>
          <h1 className="posh-page-title mt-2">Account Ledger</h1>
          <p className="mt-1 text-sm text-[color:var(--posh-fg-muted)]">
            Order-wise purchases, verified payments made to Buildohub, advance settlements, and running statement.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <a
            href={exportCsvUrl}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[color:var(--posh-border)] bg-[color:var(--posh-bg-card)] px-3.5 py-2 text-xs font-semibold text-[color:var(--posh-fg)] shadow-sm transition hover:bg-[rgba(var(--posh-wash-rgb),0.05)]"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            Export CSV
          </a>
          <a
            href={exportPdfUrl}
            className="posh-btn-solid inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold shadow-sm"
          >
            <FileText className="h-3.5 w-3.5" />
            Statement PDF
          </a>
        </div>
      </header>

      {/* Summary KPI Cards */}
      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="posh-card p-5">
          <p className="posh-label">Total Purchases</p>
          <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-[color:var(--posh-fg)]">
            {formatCurrency(ledger?.summary.totalPurchases ?? 0)}
          </p>
          <p className="mt-1 text-xs text-[color:var(--posh-fg-muted)]">
            Across {ledger?.summary.orderCount ?? 0} {ledger?.summary.orderCount === 1 ? "order" : "orders"}
          </p>
        </div>

        <div className="posh-card p-5">
          <p className="posh-label">Paid to Buildohub</p>
          <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-emerald-700">
            {formatCurrency(ledger?.summary.totalPaidToBuildohub ?? 0)}
          </p>
          <p className="mt-1 text-xs text-[color:var(--posh-fg-muted)]">
            Direct: {formatCurrency(ledger?.summary.totalPaidDirect ?? 0)} · Advance:{" "}
            {formatCurrency(ledger?.summary.totalAdvanceDeposits ?? 0)}
          </p>
        </div>

        <div className="posh-card p-5">
          <p className="posh-label">Available Advance Wallet</p>
          <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-[color:var(--posh-fg)]">
            {formatCurrency(ledger?.summary.availableAdvanceBalance ?? 0)}
          </p>
          <p className="mt-1 text-xs text-[color:var(--posh-fg-muted)]">
            Applied to orders: {formatCurrency(ledger?.summary.totalAdvanceApplied ?? 0)}
            {(ledger?.summary.pendingAdvanceBalance ?? 0) > 0
              ? ` · Pending: ${formatCurrency(ledger!.summary.pendingAdvanceBalance)}`
              : ""}
          </p>
        </div>

        <div className="posh-card p-5">
          <p className="posh-label">Net Balance Due</p>
          <p
            className={`mt-1.5 text-2xl font-extrabold tabular-nums ${
              (ledger?.summary.totalBalanceDue ?? 0) > 0 ? "text-rose-700" : "text-emerald-700"
            }`}
          >
            {formatCurrency(ledger?.summary.totalBalanceDue ?? 0)}
          </p>
          <p className="mt-1 text-xs text-[color:var(--posh-fg-muted)]">
            {(ledger?.summary.pendingOrderVerificationAmount ?? 0) > 0
              ? `Proof pending: ${formatCurrency(ledger!.summary.pendingOrderVerificationAmount)}`
              : "Settled vs. confirmed payable"}
          </p>
        </div>
      </section>

      {/* Filters */}
      <section className="posh-card space-y-3 p-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-[color:var(--posh-fg-muted)]">
              Construction Site
            </label>
            <select
              value={siteId}
              onChange={(e) => setSiteId(e.target.value)}
              className="w-full rounded-lg border border-[color:var(--posh-border)] bg-[color:var(--posh-bg-card)] px-3 py-2 text-xs font-medium text-[color:var(--posh-fg)]"
            >
              <option value="all">All Sites & Wallet</option>
              {(ledger?.sites ?? []).map((site) => (
                <option key={site.id} value={site.id}>
                  {site.name}
                </option>
              ))}
              <option value="unassigned">Unassigned Site</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-[color:var(--posh-fg-muted)]">
              Payment Status
            </label>
            <select
              value={paymentStatus}
              onChange={(e) => setPaymentStatus(e.target.value)}
              className="w-full rounded-lg border border-[color:var(--posh-border)] bg-[color:var(--posh-bg-card)] px-3 py-2 text-xs font-medium text-[color:var(--posh-fg)]"
            >
              <option value="all">All Statuses</option>
              <option value="PAID">Paid</option>
              <option value="PARTIAL">Partially Paid</option>
              <option value="PENDING_VERIFICATION">Proof Pending</option>
              <option value="UNPAID">Unpaid</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-[color:var(--posh-fg-muted)]">
              From Date
            </label>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="w-full rounded-lg border border-[color:var(--posh-border)] bg-[color:var(--posh-bg-card)] px-3 py-2 text-xs font-medium text-[color:var(--posh-fg)]"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-[color:var(--posh-fg-muted)]">
              To Date
            </label>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="w-full rounded-lg border border-[color:var(--posh-border)] bg-[color:var(--posh-bg-card)] px-3 py-2 text-xs font-medium text-[color:var(--posh-fg)]"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-[color:var(--posh-fg-muted)]">
              Search Ref / Material
            </label>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="OD/, EQ/, INV-, site..."
              className="w-full rounded-lg border border-[color:var(--posh-border)] bg-[color:var(--posh-bg-card)] px-3 py-2 text-xs font-medium text-[color:var(--posh-fg)]"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[color:var(--posh-fg-muted)]">
            <input
              type="checkbox"
              checked={includeUnconfirmed}
              onChange={(e) => setIncludeUnconfirmed(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-slate-300"
            />
            Include unconfirmed enquiries (PLACED) & cancelled orders
          </label>

          <button
            type="button"
            onClick={resetFilters}
            className="text-xs font-semibold text-[color:var(--posh-primary)] underline-offset-4 hover:underline"
          >
            Reset filters
          </button>
        </div>
      </section>

      {/* Tab Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-[color:var(--posh-border)] bg-[color:var(--posh-bg-card)] p-1">
          <button
            type="button"
            onClick={() => setActiveTab("orders")}
            className={`rounded-lg px-4 py-1.5 text-xs font-bold transition ${
              activeTab === "orders"
                ? "bg-[color:var(--posh-primary)] text-[color:var(--posh-primary-fg)] shadow-sm"
                : "text-[color:var(--posh-fg-muted)] hover:text-[color:var(--posh-fg)]"
            }`}
          >
            Order-Wise Ledger ({ledger?.orders.length ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("statement")}
            className={`rounded-lg px-4 py-1.5 text-xs font-bold transition ${
              activeTab === "statement"
                ? "bg-[color:var(--posh-primary)] text-[color:var(--posh-primary-fg)] shadow-sm"
                : "text-[color:var(--posh-fg-muted)] hover:text-[color:var(--posh-fg)]"
            }`}
          >
            Chronological Statement ({ledger?.statement.length ?? 0})
          </button>
        </div>

        {activeTab === "statement" ? (
          <button
            type="button"
            onClick={() => setStatementNewestFirst((v) => !v)}
            className="text-xs font-semibold text-[color:var(--posh-fg-muted)] hover:text-[color:var(--posh-fg)]"
          >
            Order: {statementNewestFirst ? "Newest first ↓" : "Oldest first ↑"}
          </button>
        ) : null}
      </div>

      {/* Main Content */}
      {error ? (
        <div className="posh-card p-6 text-sm font-medium text-rose-700">{error}</div>
      ) : loading && !ledger ? (
        <div className="posh-card p-6 text-sm text-[color:var(--posh-fg-muted)]">Loading account ledger…</div>
      ) : activeTab === "orders" ? (
        <section className="posh-card overflow-hidden">
          {!ledger || ledger.orders.length === 0 ? (
            <div className="p-8 text-center text-sm text-[color:var(--posh-fg-muted)]">
              No matching orders found. Adjust filters or check confirmed orders under{" "}
              <Link href="/orders" className="font-semibold text-[color:var(--posh-primary)] underline">
                My Orders
              </Link>
              .
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-left text-xs">
                <thead className="border-b border-[color:var(--posh-border)] bg-[rgba(var(--posh-wash-rgb),0.04)] text-[11px] font-bold uppercase tracking-wider text-[color:var(--posh-fg-muted)]">
                  <tr>
                    <th className="px-4 py-3">Date</th>
                    <th className="px-4 py-3">Order / Invoice</th>
                    <th className="px-4 py-3">Site</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Purchase</th>
                    <th className="px-4 py-3 text-right">Direct Paid</th>
                    <th className="px-4 py-3 text-right">Advance Used</th>
                    <th className="px-4 py-3 text-right">Balance Due</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[color:var(--posh-border)]">
                  {ledger.orders.map((row) => {
                    const expanded = Boolean(expandedOrderIds[row.orderId]);
                    const badge = PAYMENT_STATE_BADGE[row.paymentState];
                    return (
                      <OrderRowGroup
                        key={row.orderId}
                        row={row}
                        badge={badge}
                        expanded={expanded}
                        onToggle={() => toggleExpand(row.orderId)}
                      />
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : (
        <section className="posh-card overflow-hidden">
          {statementRows.length === 0 ? (
            <div className="p-8 text-center text-sm text-[color:var(--posh-fg-muted)]">
              No statement transactions found for the current filters.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[840px] text-left text-xs">
                <thead className="border-b border-[color:var(--posh-border)] bg-[rgba(var(--posh-wash-rgb),0.04)] text-[11px] font-bold uppercase tracking-wider text-[color:var(--posh-fg-muted)]">
                  <tr>
                    <th className="px-4 py-3">Date</th>
                    <th className="px-4 py-3">Reference</th>
                    <th className="px-4 py-3">Particulars</th>
                    <th className="px-4 py-3">Site / Account</th>
                    <th className="px-4 py-3">Mode</th>
                    <th className="px-4 py-3 text-right">Debit (Purchase)</th>
                    <th className="px-4 py-3 text-right">Credit (Paid)</th>
                    <th className="px-4 py-3 text-right">Running Balance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[color:var(--posh-border)]">
                  {statementRows.map((entry) => (
                    <tr key={entry.id} className="hover:bg-[rgba(var(--posh-wash-rgb),0.02)]">
                      <td className="whitespace-nowrap px-4 py-3 text-[color:var(--posh-fg-muted)]">
                        {fmtDate(entry.date)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 font-semibold text-[color:var(--posh-fg)]">
                        {entry.orderId ? (
                          <Link href={`/orders/${entry.orderId}`} className="text-[color:var(--posh-primary)] hover:underline">
                            {entry.reference}
                          </Link>
                        ) : (
                          entry.reference
                        )}
                      </td>
                      <td className="px-4 py-3 text-[color:var(--posh-fg)]">
                        <div className="font-medium">{entry.particulars}</div>
                        {entry.receiptId && entry.receiptNumber ? (
                          <a
                            href={`/api/builder/advance/receipts/${entry.receiptId}/pdf`}
                            target="_blank"
                            rel="noreferrer"
                            className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-semibold text-[color:var(--posh-primary)] hover:underline"
                          >
                            <Download className="h-3 w-3" />
                            Receipt {entry.receiptNumber}
                          </a>
                        ) : null}
                      </td>
                      <td className="px-4 py-3 text-[color:var(--posh-fg-muted)]">{entry.siteName}</td>
                      <td className="whitespace-nowrap px-4 py-3 text-[color:var(--posh-fg-muted)]">{entry.mode}</td>
                      <td className="whitespace-nowrap px-4 py-3 text-right font-semibold tabular-nums text-[color:var(--posh-fg)]">
                        {entry.debitAmount > 0 ? formatCurrency(entry.debitAmount) : "—"}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right font-semibold tabular-nums text-emerald-700">
                        {entry.creditAmount > 0 ? formatCurrency(entry.creditAmount) : "—"}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right font-bold tabular-nums text-[color:var(--posh-fg)]">
                        {formatCurrency(entry.runningBalance)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function OrderRowGroup({
  row,
  badge,
  expanded,
  onToggle,
}: {
  row: BuyerLedgerOrderRow;
  badge: { label: string; className: string };
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <>
      <tr className="cursor-pointer transition hover:bg-[rgba(var(--posh-wash-rgb),0.03)]" onClick={onToggle}>
        <td className="whitespace-nowrap px-4 py-3 text-[color:var(--posh-fg-muted)]">
          <div className="flex items-center gap-1.5">
            {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            <span>{fmtDate(row.createdAt)}</span>
          </div>
        </td>
        <td className="px-4 py-3">
          <Link
            href={`/orders/${row.orderId}`}
            onClick={(e) => e.stopPropagation()}
            className="font-bold text-[color:var(--posh-primary)] hover:underline"
          >
            {row.orderReference}
          </Link>
          {row.invoiceNumber ? (
            <div className="text-[11px] text-[color:var(--posh-fg-muted)]">Inv: {row.invoiceNumber}</div>
          ) : null}
        </td>
        <td className="px-4 py-3 text-[color:var(--posh-fg)]">{row.siteName}</td>
        <td className="px-4 py-3">
          <span className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-bold ${badge.className}`}>
            {badge.label}
          </span>
        </td>
        <td className="whitespace-nowrap px-4 py-3 text-right font-semibold tabular-nums text-[color:var(--posh-fg)]">
          {formatCurrency(row.purchaseAmount)}
        </td>
        <td className="whitespace-nowrap px-4 py-3 text-right font-medium tabular-nums text-emerald-700">
          {formatCurrency(row.directPaidAmount)}
        </td>
        <td className="whitespace-nowrap px-4 py-3 text-right font-medium tabular-nums text-[color:var(--posh-fg-muted)]">
          {formatCurrency(row.advanceAppliedAmount)}
          {row.activeReservedAmount > 0 ? (
            <div className="text-[10px] text-amber-700">+{formatCurrency(row.activeReservedAmount)} reserved</div>
          ) : null}
        </td>
        <td
          className={`whitespace-nowrap px-4 py-3 text-right font-bold tabular-nums ${
            row.balanceDue > 0 ? "text-rose-700" : "text-emerald-700"
          }`}
        >
          {formatCurrency(row.balanceDue)}
        </td>
      </tr>

      {expanded ? (
        <tr className="bg-[rgba(var(--posh-wash-rgb),0.025)]">
          <td colSpan={8} className="px-6 py-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div>
                <p className="mb-2 text-[11px] font-bold uppercase tracking-wider text-[color:var(--posh-fg-muted)]">
                  Order Items ({row.items.length})
                </p>
                <div className="space-y-1.5">
                  {row.items.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between rounded-lg border border-[color:var(--posh-border)] bg-[color:var(--posh-bg-card)] px-3 py-1.5 text-xs"
                    >
                      <span className="font-medium text-[color:var(--posh-fg)]">
                        {item.productName} ({item.quantity} {item.unit})
                      </span>
                      <span className="font-semibold tabular-nums text-[color:var(--posh-fg)]">
                        {formatCurrency(item.lineTotal)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <p className="mb-2 text-[11px] font-bold uppercase tracking-wider text-[color:var(--posh-fg-muted)]">
                  Payments & Advance Allocations
                </p>
                {row.payments.length === 0 ? (
                  <p className="text-xs text-[color:var(--posh-fg-muted)]">
                    No payments recorded for this order yet.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {row.payments.map((pay) => (
                      <div
                        key={pay.id}
                        className="flex items-center justify-between rounded-lg border border-[color:var(--posh-border)] bg-[color:var(--posh-bg-card)] px-3 py-1.5 text-xs"
                      >
                        <div>
                          <span className="font-semibold text-[color:var(--posh-fg)]">{pay.typeLabel}</span>
                          <span className="ml-2 text-[11px] text-[color:var(--posh-fg-muted)]">
                            {fmtDate(pay.date)} · {pay.mode}
                          </span>
                        </div>
                        <span className="font-bold tabular-nums text-emerald-700">{formatCurrency(pay.amount)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </td>
        </tr>
      ) : null}
    </>
  );
}

