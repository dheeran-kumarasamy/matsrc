"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";

export type BuyerQuoteItem = {
  id: string;
  supplierId: string;
  supplierName: string;
  lineItemId: string;
  materialName: string;
  quantity: number;
  unit: string;
  buyerUnitPrice: number;
  currency: string;
  leadTimeDays: number | null;
  freightCharges?: number | null;
  loadingCharges?: number | null;
  unloadingCharges?: number | null;
  otherCharges?: number | null;
  chargesSubtotal?: number;
  chargesGstAmount?: number;
  chargesTotal?: number;
  dispatchDate?: string | null;
  lineSubtotal: number;
  gstRatePercent: number;
  gstAmount: number;
  lineTotal: number;
  sentToBuyerAt: string | null;
  isSelected: boolean;
};

export type BuyerSupplierSummary = {
  supplierId: string;
  supplierName: string;
  representativeQuoteId: string;
  quotedItemCount: number;
  totalOrderItemCount: number;
  itemsSubtotal: number;
  itemsGst: number;
  itemsTotal: number;
  freightCharges?: number | null;
  loadingCharges?: number | null;
  unloadingCharges?: number | null;
  otherCharges?: number | null;
  chargesSubtotal: number;
  chargesGstAmount: number;
  chargesTotal: number;
  grandTotal: number;
  dispatchDate: string | null;
  leadTimeDays: number | null;
  isSelected: boolean;
  lines: BuyerQuoteItem[];
};

export type BuyerQuotesPayload = {
  orderId: string;
  enquiryId: string;
  status: string;
  isLocked: boolean;
  lockReason: string | null;
  selectedSupplierId: string | null;
  selectedQuoteId: string | null;
  totalOrderItemCount?: number;
  quotes: BuyerQuoteItem[];
  supplierSummaries?: BuyerSupplierSummary[];
};

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function fmtInr(value: number): string {
  return `₹${value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function BuyerQuotationSelector({ orderId }: { orderId: string }) {
  const router = useRouter();
  const [data, setData] = useState<BuyerQuotesPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectingQuoteId, setSelectingQuoteId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const fetchQuotes = async () => {
    try {
      const res = await fetch(`/api/builder/orders/${orderId}/quotes`, { cache: "no-store" });
      if (res.ok) {
        const json = await res.json();
        setData(json);
      }
    } catch (err) {
      console.error("Failed to load quotations:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchQuotes();
  }, [orderId]);

  const supplierOptions = useMemo<BuyerSupplierSummary[]>(() => {
    if (!data) return [];
    if (data.supplierSummaries && data.supplierSummaries.length > 0) {
      return data.supplierSummaries;
    }

    const totalOrderItemCount =
      data.totalOrderItemCount ?? new Set(data.quotes.map((q) => q.lineItemId)).size;
    const grouped = new Map<string, BuyerQuoteItem[]>();
    for (const q of data.quotes) {
      const list = grouped.get(q.supplierId) ?? [];
      list.push(q);
      grouped.set(q.supplierId, list);
    }

    return Array.from(grouped.entries())
      .map(([supplierId, lines]) => {
        const itemsSubtotal = round2(lines.reduce((s, l) => s + l.lineSubtotal, 0));
        const itemsGst = round2(lines.reduce((s, l) => s + l.gstAmount, 0));
        const itemsTotal = round2(lines.reduce((s, l) => s + l.lineTotal, 0));
        const extras =
          lines.find(
            (l) =>
              l.freightCharges != null ||
              l.loadingCharges != null ||
              l.unloadingCharges != null ||
              l.otherCharges != null ||
              l.dispatchDate != null
          ) ?? lines[0];

        const chargesTotal = extras?.chargesTotal ?? 0;
        const grandTotal = round2(itemsTotal + chargesTotal);
        return {
          supplierId,
          supplierName: lines[0].supplierName,
          representativeQuoteId: lines[0].id,
          quotedItemCount: new Set(lines.map((l) => l.lineItemId)).size,
          totalOrderItemCount,
          itemsSubtotal,
          itemsGst,
          itemsTotal,
          freightCharges: extras?.freightCharges ?? null,
          loadingCharges: extras?.loadingCharges ?? null,
          unloadingCharges: extras?.unloadingCharges ?? null,
          otherCharges: extras?.otherCharges ?? null,
          chargesSubtotal: extras?.chargesSubtotal ?? 0,
          chargesGstAmount: extras?.chargesGstAmount ?? 0,
          chargesTotal,
          grandTotal,
          dispatchDate: extras?.dispatchDate ?? null,
          leadTimeDays: extras?.leadTimeDays ?? null,
          isSelected: lines.some((l) => l.isSelected),
          lines,
        };
      })
      .sort((a, b) => a.grandTotal - b.grandTotal);
  }, [data]);

  const handleSelectSupplierQuote = async (quoteId: string) => {
    if (data?.isLocked) return;

    setSelectingQuoteId(quoteId);
    setError(null);
    setSuccessMessage(null);

    try {
      const res = await fetch(`/api/builder/orders/${orderId}/select-quote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ quoteId }),
      });

      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error || "Failed to select quotation");
      }

      setSuccessMessage(json?.message || "Quotation confirmed successfully.");
      await fetchQuotes();
      router.refresh();
    } catch (err: any) {
      setError(err?.message || "Failed to confirm quotation");
    } finally {
      setSelectingQuoteId(null);
    }
  };

  if (loading) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <p className="text-sm text-slate-500">Checking available quotations...</p>
      </div>
    );
  }

  if (!data || supplierOptions.length === 0) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-blue-50 text-blue-600">
            <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          </div>
          <div>
            <h3 className="text-base font-bold text-slate-900">Quotations Under Review</h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Your RFQ has been broadcasted to registered suppliers. Buildohub is reviewing prices and negotiating the best terms. You will receive an alert as soon as quotations are ready.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const hasSelectedQuote = supplierOptions.some((s) => s.isSelected);
  const completeOptions = supplierOptions.filter((s) => s.quotedItemCount >= s.totalOrderItemCount);
  const lowestCompleteTotal =
    completeOptions.length > 1 ? Math.min(...completeOptions.map((s) => s.grandTotal)) : null;

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
        <div>
          <h3 className="text-base font-bold text-slate-900">Quotations for this Enquiry</h3>
          <p className="text-xs text-slate-500">
            Compare line-item rates and total order value across suppliers. Select an option to confirm pricing until a Purchase Order is issued or payment is completed.
          </p>
        </div>
        <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700">
          {supplierOptions.length} Supplier Option{supplierOptions.length === 1 ? "" : "s"} Available
        </span>
      </div>

      {error && (
        <div className="rounded-lg bg-rose-50 p-3 text-xs font-medium text-rose-800 border border-rose-200">
          {error}
        </div>
      )}

      {successMessage && (
        <div className="rounded-lg bg-emerald-50 p-3 text-xs font-medium text-emerald-800 border border-emerald-200">
          {successMessage}
        </div>
      )}

      {data.isLocked && (
        <div className="rounded-lg bg-amber-50 p-3 text-xs text-amber-900 border border-amber-200 flex items-center gap-2">
          <svg className="h-4 w-4 shrink-0 text-amber-600" fill="currentColor" viewBox="0 0 20 20">
            <path fillRule="evenodd" d="M5 9V7a5 5 0 0110 0v2a2 2 0 012 2v5a2 2 0 01-2 2H5a2 2 0 01-2-2v-5a2 2 0 012-2zm8-2v2H7V7a3 3 0 016 0z" clipRule="evenodd" />
          </svg>
          <span>
            <strong>Quotation Locked:</strong> {data.lockReason || "A Purchase Order has been issued or payment has already been made."}
          </span>
        </div>
      )}

      <div className="space-y-4">
        {supplierOptions.map((option) => {
          const isPartial = option.totalOrderItemCount > 0 && option.quotedItemCount < option.totalOrderItemCount;
          const isLowest = !isPartial && lowestCompleteTotal !== null && option.grandTotal === lowestCompleteTotal;

          return (
            <div
              key={option.supplierId}
              className={`rounded-xl border p-4 transition-all ${
                option.isSelected
                  ? "border-emerald-500 bg-emerald-50/20 ring-1 ring-emerald-500"
                  : "border-slate-200 bg-white hover:border-slate-300 shadow-sm"
              }`}
            >
              {/* Supplier Header + Order Total */}
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-slate-900 text-base">{option.supplierName}</span>
                    {option.isSelected ? (
                      <span className="rounded-full bg-emerald-600 px-2.5 py-0.5 text-xs font-bold text-white flex items-center gap-1">
                        <svg className="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M5 13l4 4L19 7" />
                        </svg>
                        Selected
                      </span>
                    ) : (
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">
                        Option
                      </span>
                    )}
                    {isLowest && (
                      <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
                        Best Total Price
                      </span>
                    )}
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                        isPartial ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-700"
                      }`}
                    >
                      {option.quotedItemCount}/{option.totalOrderItemCount} items quoted
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
                    {option.dispatchDate && <span>Dispatch Date: <strong className="text-slate-700">{option.dispatchDate}</strong></span>}
                    {option.leadTimeDays && <span>Est. Lead Time: <strong className="text-slate-700">{option.leadTimeDays} business days</strong></span>}
                  </div>
                </div>

                <div className="text-right">
                  <span className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Total Order Value
                  </span>
                  <span className="text-xl font-extrabold text-slate-950">{fmtInr(option.grandTotal)}</span>
                </div>
              </div>

              {/* Per-Line Quotation Breakdown */}
              <div className="mt-3 overflow-x-auto">
                <table className="min-w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-100 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      <th className="py-2 pr-3">Material</th>
                      <th className="py-2 px-2 text-right">Qty</th>
                      <th className="py-2 px-2 text-right">Unit Rate</th>
                      <th className="py-2 px-2 text-right">Subtotal</th>
                      <th className="py-2 px-2 text-right">GST</th>
                      <th className="py-2 pl-2 text-right">Line Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {option.lines.map((line) => (
                      <tr key={line.id} className="text-slate-700">
                        <td className="py-2 pr-3 font-medium text-slate-900">{line.materialName}</td>
                        <td className="py-2 px-2 text-right whitespace-nowrap">
                          {line.quantity} {line.unit}
                        </td>
                        <td className="py-2 px-2 text-right whitespace-nowrap font-semibold text-slate-900">
                          {fmtInr(line.buyerUnitPrice)}/{line.unit}
                        </td>
                        <td className="py-2 px-2 text-right whitespace-nowrap">{fmtInr(line.lineSubtotal)}</td>
                        <td className="py-2 px-2 text-right whitespace-nowrap text-slate-500">
                          {fmtInr(line.gstAmount)} ({line.gstRatePercent}%)
                        </td>
                        <td className="py-2 pl-2 text-right whitespace-nowrap font-bold text-slate-950">
                          {fmtInr(line.lineTotal)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Order Charges & Final Payable Summary */}
              <div className="mt-3 rounded-lg bg-slate-50 p-3 text-xs space-y-1">
                <div className="flex justify-between text-slate-600">
                  <span>Items Subtotal (Excl. GST):</span>
                  <span className="font-medium text-slate-800">{fmtInr(option.itemsSubtotal)}</span>
                </div>
                <div className="flex justify-between text-slate-600">
                  <span>Items GST:</span>
                  <span className="font-medium text-slate-800">{fmtInr(option.itemsGst)}</span>
                </div>
                {(option.freightCharges ?? 0) > 0 && (
                  <div className="flex justify-between text-slate-600">
                    <span>Freight Charges:</span>
                    <span>{fmtInr(option.freightCharges!)}</span>
                  </div>
                )}
                {(option.loadingCharges ?? 0) > 0 && (
                  <div className="flex justify-between text-slate-600">
                    <span>Loading Charges:</span>
                    <span>{fmtInr(option.loadingCharges!)}</span>
                  </div>
                )}
                {(option.unloadingCharges ?? 0) > 0 && (
                  <div className="flex justify-between text-slate-600">
                    <span>Unloading Charges:</span>
                    <span>{fmtInr(option.unloadingCharges!)}</span>
                  </div>
                )}
                {(option.otherCharges ?? 0) > 0 && (
                  <div className="flex justify-between text-slate-600">
                    <span>Other Charges:</span>
                    <span>{fmtInr(option.otherCharges!)}</span>
                  </div>
                )}
                {(option.chargesGstAmount ?? 0) > 0 && (
                  <div className="flex justify-between text-slate-600">
                    <span>GST on Extra Charges (18%):</span>
                    <span>{fmtInr(option.chargesGstAmount)}</span>
                  </div>
                )}
                <div className="flex justify-between border-t border-slate-200 pt-2 text-sm font-extrabold text-slate-950">
                  <span>Total Order Value (Total Payable):</span>
                  <span>{fmtInr(option.grandTotal)}</span>
                </div>
              </div>

              {/* Action Footer */}
              <div className="mt-4 pt-3 border-t border-slate-100">
                {option.isSelected ? (
                  <button
                    type="button"
                    disabled
                    className="w-full rounded-lg bg-emerald-100 py-2 text-xs font-bold text-emerald-800 cursor-default"
                  >
                    ✓ Current Active Quotation
                  </button>
                ) : isPartial ? (
                  <button
                    type="button"
                    disabled
                    className="w-full rounded-lg bg-amber-50 border border-amber-200 py-2 text-xs font-semibold text-amber-800 cursor-not-allowed"
                  >
                    Partial quote ({option.quotedItemCount}/{option.totalOrderItemCount} items) — awaiting remaining items
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={data.isLocked || selectingQuoteId === option.representativeQuoteId}
                    onClick={() => handleSelectSupplierQuote(option.representativeQuoteId)}
                    className={`w-full rounded-lg py-2 text-xs font-bold transition-all shadow-sm ${
                      data.isLocked
                        ? "bg-slate-100 text-slate-400 cursor-not-allowed"
                        : hasSelectedQuote
                        ? "bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 hover:border-slate-400"
                        : "bg-slate-900 text-white hover:bg-slate-800"
                    }`}
                  >
                    {selectingQuoteId === option.representativeQuoteId
                      ? "Updating..."
                      : hasSelectedQuote
                      ? "Switch to this Quote"
                      : "Confirm this Quote"}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
