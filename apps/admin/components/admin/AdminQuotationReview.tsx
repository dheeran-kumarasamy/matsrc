"use client";

import { useMemo, useState } from "react";

export type AdminSupplierQuote = {
  id: string;
  enquiryId: string;
  supplierId: string;
  supplierName: string;
  lineItemId: string;
  materialName: string;
  quantity: number;
  unit: string;
  supplierUnitPrice: number;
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
  status: "PENDING_ADMIN_REVIEW" | "SENT_TO_BUYER" | "REJECTED";
  sentToBuyerAt: string | null;
  reviewedByAdminId: string | null;
  adminNotes: string | null;
  createdAt: string;
  markupPercent: number;
  markupAmount: number;
  buyerUnitPrice: number;
  buyerLineSubtotal: number;
  gstRatePercent: number;
  buyerGstAmount: number;
  buyerLineTotal: number;
  isCurrentlySelected: boolean;
};

export type AdminSupplierSummary = {
  supplierId: string;
  supplierName: string;
  latestSubmittedAt: string | null;
  quotedItemCount: number;
  totalOrderItemCount: number;
  supplierBaseSubtotal: number;
  buyerItemsSubtotal: number;
  buyerItemsGst: number;
  buyerItemsTotal: number;
  freightCharges?: number | null;
  loadingCharges?: number | null;
  unloadingCharges?: number | null;
  otherCharges?: number | null;
  chargesSubtotal: number;
  chargesGstAmount: number;
  chargesTotal: number;
  dispatchDate: string | null;
  leadTimeDays: number | null;
  buyerGrandTotal: number;
  totalGrossMargin: number;
  sentToBuyerCount: number;
  pendingReviewCount: number;
  rejectedCount: number;
  isCurrentlySelected: boolean;
};

export type AdminOrderItemInfo = {
  id: string;
  productId: string;
  name: string;
  quantity: number;
  unit: string;
};

export type AdminQuotationData = {
  orderId: string;
  enquiryId: string;
  status: string;
  paymentStatus: string;
  isLocked: boolean;
  lockReason: string | null;
  selectedSupplierId: string | null;
  selectedQuoteId: string | null;
  items?: AdminOrderItemInfo[];
  quotes: AdminSupplierQuote[];
  supplierSummaries?: AdminSupplierSummary[];
};

type MarkupMode = "PERCENT" | "FLAT";

type MarkupEdit = {
  markupType: MarkupMode;
  markupPercent: number;
  markupAmount: number;
  buyerUnitPrice: number;
  priceSource: "PERCENT" | "FLAT" | "BUYER_PRICE";
  adminNotes: string;
};

type BulkMarkupInput = {
  markupType: MarkupMode;
  value: string;
};

type PendingZeroMarkupConfirm =
  | { kind: "single"; quote: AdminSupplierQuote; zeroQuotes: AdminSupplierQuote[] }
  | { kind: "batch"; supplierId: string; quotes: AdminSupplierQuote[]; zeroQuotes: AdminSupplierQuote[] };

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function fmtInr(value: number): string {
  return `₹${value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function buildInitialEdit(q: AdminSupplierQuote): MarkupEdit {
  const markupAmount = Math.max(0, round2(q.markupAmount ?? q.buyerUnitPrice - q.supplierUnitPrice));
  const buyerFromPercent = round2(q.supplierUnitPrice * (1 + q.markupPercent / 100));
  const isFlatExact =
    markupAmount > 0 &&
    Math.abs(q.buyerUnitPrice - buyerFromPercent) > 0.009 &&
    Math.abs(q.buyerUnitPrice - round2(q.supplierUnitPrice + markupAmount)) <= 0.01;

  return {
    markupType: isFlatExact ? "FLAT" : "PERCENT",
    markupPercent: q.markupPercent,
    markupAmount,
    buyerUnitPrice: q.buyerUnitPrice,
    priceSource: isFlatExact ? "FLAT" : "PERCENT",
    adminNotes: q.adminNotes || "",
  };
}

function applyPercentToQuote(quote: AdminSupplierQuote, newPercent: number, adminNotes: string): MarkupEdit {
  const validPercent = Number.isFinite(newPercent) && newPercent >= 0 ? newPercent : 0;
  const derivedBuyerPrice = round2(quote.supplierUnitPrice * (1 + validPercent / 100));
  const derivedFlatAmount = Math.max(0, round2(derivedBuyerPrice - quote.supplierUnitPrice));
  return {
    markupType: "PERCENT",
    markupPercent: validPercent,
    markupAmount: derivedFlatAmount,
    buyerUnitPrice: derivedBuyerPrice,
    priceSource: "PERCENT",
    adminNotes,
  };
}

function applyFlatToQuote(quote: AdminSupplierQuote, newFlatAmount: number, adminNotes: string): MarkupEdit {
  const validFlat = Number.isFinite(newFlatAmount) && newFlatAmount >= 0 ? round2(newFlatAmount) : 0;
  const derivedBuyerPrice = round2(quote.supplierUnitPrice + validFlat);
  const derivedPercent =
    quote.supplierUnitPrice > 0 ? round2((validFlat / quote.supplierUnitPrice) * 100) : 0;
  return {
    markupType: "FLAT",
    markupPercent: derivedPercent,
    markupAmount: validFlat,
    buyerUnitPrice: derivedBuyerPrice,
    priceSource: "FLAT",
    adminNotes,
  };
}

function buildQuoteReviewPayload(edit: MarkupEdit) {
  if (edit.priceSource === "FLAT") {
    return {
      markupType: "FLAT" as const,
      markupAmount: edit.markupAmount,
      markupPercent: edit.markupPercent,
      buyerUnitPrice: edit.buyerUnitPrice,
      adminNotes: edit.adminNotes,
    };
  }
  if (edit.priceSource === "BUYER_PRICE") {
    return {
      buyerUnitPrice: edit.buyerUnitPrice,
      markupPercent: edit.markupPercent,
      markupAmount: edit.markupAmount,
      adminNotes: edit.adminNotes,
    };
  }
  return {
    markupType: "PERCENT" as const,
    markupPercent: edit.markupPercent,
    markupAmount: edit.markupAmount,
    buyerUnitPrice: edit.buyerUnitPrice,
    adminNotes: edit.adminNotes,
  };
}

export function AdminQuotationReview({ initialData }: { initialData: AdminQuotationData }) {
  const [data, setData] = useState<AdminQuotationData>(initialData);
  const [markupEdits, setMarkupEdits] = useState<Record<string, MarkupEdit>>(() => {
    const edits: Record<string, MarkupEdit> = {};
    for (const q of initialData.quotes) {
      edits[q.id] = buildInitialEdit(q);
    }
    return edits;
  });

  const [bulkMarkups, setBulkMarkups] = useState<Record<string, BulkMarkupInput>>({});
  const [zeroMarkupConfirm, setZeroMarkupConfirm] = useState<PendingZeroMarkupConfirm | null>(null);
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [selectedSupplierFilter, setSelectedSupplierFilter] = useState<string | null>(null);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const getEdit = (quote: AdminSupplierQuote): MarkupEdit =>
    markupEdits[quote.id] || buildInitialEdit(quote);

  const handleMarkupModeChange = (quote: AdminSupplierQuote, markupType: MarkupMode) => {
    setMarkupEdits((prev) => {
      const current = prev[quote.id] || buildInitialEdit(quote);
      return {
        ...prev,
        [quote.id]: {
          ...current,
          markupType,
          priceSource: markupType,
        },
      };
    });
  };

  const handleMarkupPercentChange = (quote: AdminSupplierQuote, newPercent: number) => {
    setMarkupEdits((prev) => {
      const notes = prev[quote.id]?.adminNotes ?? quote.adminNotes ?? "";
      return {
        ...prev,
        [quote.id]: applyPercentToQuote(quote, newPercent, notes),
      };
    });
  };

  const handleFlatMarkupChange = (quote: AdminSupplierQuote, newFlatAmount: number) => {
    setMarkupEdits((prev) => {
      const notes = prev[quote.id]?.adminNotes ?? quote.adminNotes ?? "";
      return {
        ...prev,
        [quote.id]: applyFlatToQuote(quote, newFlatAmount, notes),
      };
    });
  };

  const handleBuyerUnitPriceChange = (quote: AdminSupplierQuote, newPrice: number) => {
    const validPrice = Number.isFinite(newPrice) && newPrice >= 0 ? newPrice : 0;
    const markupAmt = Math.max(0, round2(validPrice - quote.supplierUnitPrice));
    const derivedPercent =
      quote.supplierUnitPrice > 0 ? round2((markupAmt / quote.supplierUnitPrice) * 100) : 0;

    setMarkupEdits((prev) => {
      const current = prev[quote.id] || buildInitialEdit(quote);
      return {
        ...prev,
        [quote.id]: {
          ...current,
          markupPercent: derivedPercent,
          markupAmount: markupAmt,
          buyerUnitPrice: validPrice,
          priceSource: "BUYER_PRICE",
        },
      };
    });
  };

  const handleBulkMarkupChange = (supplierId: string, patch: Partial<BulkMarkupInput>) => {
    setBulkMarkups((prev) => {
      const current = prev[supplierId] || { markupType: "PERCENT" as const, value: "" };
      return {
        ...prev,
        [supplierId]: { ...current, ...patch },
      };
    });
  };

  const handleApplyBulkMarkup = (supplierId: string, quotes: AdminSupplierQuote[]) => {
    const bulk = bulkMarkups[supplierId] || { markupType: "PERCENT" as const, value: "" };
    const parsed = parseFloat(bulk.value);
    if (!Number.isFinite(parsed) || parsed < 0) {
      setMessage({ type: "error", text: "Enter a valid non-negative bulk markup value before applying." });
      return;
    }

    setMarkupEdits((prev) => {
      const next = { ...prev };
      for (const q of quotes) {
        const notes = prev[q.id]?.adminNotes ?? q.adminNotes ?? "";
        next[q.id] =
          bulk.markupType === "FLAT"
            ? applyFlatToQuote(q, parsed, notes)
            : applyPercentToQuote(q, parsed, notes);
      }
      return next;
    });

    setMessage({
      type: "success",
      text:
        bulk.markupType === "FLAT"
          ? `Applied +₹${parsed}/unit flat markup to all ${quotes.length} line(s) for ${quotes[0]?.supplierName ?? "supplier"}. Review totals and click Approve & Send All when ready.`
          : `Applied +${parsed}% markup to all ${quotes.length} line(s) for ${quotes[0]?.supplierName ?? "supplier"}. Review totals and click Approve & Send All when ready.`,
    });
  };

  const handleNotesChange = (quoteId: string, notes: string) => {
    setMarkupEdits((prev) => {
      const existing = prev[quoteId];
      return {
        ...prev,
        [quoteId]: existing
          ? { ...existing, adminNotes: notes }
          : {
              markupType: "PERCENT",
              markupPercent: 0,
              markupAmount: 0,
              buyerUnitPrice: 0,
              priceSource: "PERCENT",
              adminNotes: notes,
            },
      };
    });
  };

  const refreshQuotes = async (reviewedIds: string[]) => {
    const refreshed: AdminQuotationData = await fetch(`/api/admin/orders/${data.orderId}/quotes`, {
      cache: "no-store",
    }).then((r) => r.json());
    if (!refreshed?.quotes) return;

    const reviewedSet = new Set(reviewedIds);
    setData(refreshed);
    setMarkupEdits((prev) => {
      const next: Record<string, MarkupEdit> = {};
      for (const q of refreshed.quotes) {
        if (!reviewedSet.has(q.id) && prev[q.id]) {
          next[q.id] = prev[q.id];
        } else {
          next[q.id] = buildInitialEdit(q);
        }
      }
      return next;
    });
  };

  const getZeroMarkupQuotes = (quotes: AdminSupplierQuote[]) =>
    quotes.filter((q) => round2(getEdit(q).buyerUnitPrice - q.supplierUnitPrice) <= 0);

  const submitReviewAction = async (quote: AdminSupplierQuote, action: "SEND_TO_BUYER" | "REJECT") => {
    setLoadingKey(quote.id);
    setMessage(null);
    const edit = getEdit(quote);

    try {
      const response = await fetch(`/api/admin/orders/${data.orderId}/quotes/${quote.id}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          ...buildQuoteReviewPayload(edit),
        }),
      });

      const resData = await response.json();
      if (!response.ok) {
        throw new Error(resData?.error || resData?.message || "Failed to process quote review");
      }

      setMessage({
        type: "success",
        text: action === "SEND_TO_BUYER" ? "Quotation line approved and released to buyer." : "Quotation line rejected.",
      });

      await refreshQuotes([quote.id]);
    } catch (err: any) {
      setMessage({ type: "error", text: err?.message || "An error occurred." });
    } finally {
      setLoadingKey(null);
    }
  };

  const handleReviewAction = async (quote: AdminSupplierQuote, action: "SEND_TO_BUYER" | "REJECT") => {
    if (action === "SEND_TO_BUYER") {
      const zeroQuotes = getZeroMarkupQuotes([quote]);
      if (zeroQuotes.length > 0) {
        setZeroMarkupConfirm({ kind: "single", quote, zeroQuotes });
        return;
      }
    }
    await submitReviewAction(quote, action);
  };

  const submitSupplierBatchAction = async (
    supplierId: string,
    targetQuotes: AdminSupplierQuote[],
    action: "SEND_TO_BUYER" | "REJECT"
  ) => {
    if (targetQuotes.length === 0) return;

    setLoadingKey(`batch:${supplierId}:${action}`);
    setMessage(null);

    try {
      const response = await fetch(`/api/admin/orders/${data.orderId}/quotes/review-batch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          items: targetQuotes.map((q) => ({
            quoteId: q.id,
            ...buildQuoteReviewPayload(getEdit(q)),
          })),
        }),
      });

      const resData = await response.json();
      if (!response.ok) {
        throw new Error(resData?.error || resData?.message || "Failed to process batch review");
      }

      setMessage({
        type: "success",
        text:
          action === "SEND_TO_BUYER"
            ? `Released ${targetQuotes.length} line quote(s) from ${targetQuotes[0]?.supplierName ?? "supplier"} to the buyer.`
            : `Rejected ${targetQuotes.length} line quote(s) from ${targetQuotes[0]?.supplierName ?? "supplier"}.`,
      });

      await refreshQuotes(targetQuotes.map((q) => q.id));
    } catch (err: any) {
      setMessage({ type: "error", text: err?.message || "An error occurred." });
    } finally {
      setLoadingKey(null);
    }
  };

  const handleSupplierBatchAction = async (
    supplierId: string,
    quotes: AdminSupplierQuote[],
    action: "SEND_TO_BUYER" | "REJECT"
  ) => {
    const targetQuotes =
      action === "SEND_TO_BUYER"
        ? quotes
        : quotes.filter((q) => q.status !== "REJECTED");

    if (targetQuotes.length === 0) return;

    if (action === "SEND_TO_BUYER") {
      const zeroQuotes = getZeroMarkupQuotes(targetQuotes);
      if (zeroQuotes.length > 0) {
        setZeroMarkupConfirm({ kind: "batch", supplierId, quotes: targetQuotes, zeroQuotes });
        return;
      }
    }

    await submitSupplierBatchAction(supplierId, targetQuotes, action);
  };

  // Compute live per-supplier order totals from the latest quotes + live markup edits
  const liveSupplierSummaries = useMemo(() => {
    const totalOrderItemCount =
      data.items?.length ?? new Set(data.quotes.map((q) => q.lineItemId)).size;

    const bySupplier = new Map<string, AdminSupplierQuote[]>();
    for (const q of data.quotes) {
      const list = bySupplier.get(q.supplierId) ?? [];
      list.push(q);
      bySupplier.set(q.supplierId, list);
    }

    return Array.from(bySupplier.entries())
      .map(([supplierId, supplierLines]) => {
        const activeLines = supplierLines.filter((q) => q.status !== "REJECTED");
        const linesForTotals = activeLines.length > 0 ? activeLines : supplierLines;

        let supplierBaseSubtotal = 0;
        let buyerItemsSubtotal = 0;
        let buyerItemsGst = 0;
        let buyerItemsTotal = 0;

        for (const q of linesForTotals) {
          const edit = markupEdits[q.id] || buildInitialEdit(q);
          const lineBase = round2(q.supplierUnitPrice * q.quantity);
          const lineSub = round2(edit.buyerUnitPrice * q.quantity);
          const lineGst = round2((lineSub * q.gstRatePercent) / 100);
          supplierBaseSubtotal += lineBase;
          buyerItemsSubtotal += lineSub;
          buyerItemsGst += lineGst;
          buyerItemsTotal += round2(lineSub + lineGst);
        }

        const serverSummary = data.supplierSummaries?.find((s) => s.supplierId === supplierId);
        const quoteWithExtras =
          linesForTotals.find(
            (q) =>
              q.freightCharges != null ||
              q.loadingCharges != null ||
              q.unloadingCharges != null ||
              q.otherCharges != null ||
              q.dispatchDate != null
          ) ?? linesForTotals[0];

        const chargesSubtotal = serverSummary?.chargesSubtotal ?? quoteWithExtras?.chargesSubtotal ?? 0;
        const chargesGstAmount = serverSummary?.chargesGstAmount ?? quoteWithExtras?.chargesGstAmount ?? 0;
        const chargesTotal = serverSummary?.chargesTotal ?? quoteWithExtras?.chargesTotal ?? 0;
        const buyerGrandTotal = round2(buyerItemsTotal + chargesTotal);
        const totalGrossMargin = round2(buyerItemsSubtotal - supplierBaseSubtotal);

        const latestSubmittedAt = supplierLines.reduce<string | null>((latest, q) => {
          if (!latest) return q.createdAt;
          return new Date(q.createdAt).getTime() >= new Date(latest).getTime() ? q.createdAt : latest;
        }, null);

        const leadTimeDays =
          linesForTotals.reduce<number | null>(
            (maxLead, q) => (q.leadTimeDays != null ? Math.max(maxLead ?? 0, q.leadTimeDays) : maxLead),
            null
          ) ?? null;

        return {
          supplierId,
          supplierName: supplierLines[0]?.supplierName ?? "Unknown Supplier",
          quotes: supplierLines,
          latestSubmittedAt,
          quotedItemCount: new Set(supplierLines.map((q) => q.lineItemId)).size,
          totalOrderItemCount,
          supplierBaseSubtotal: round2(supplierBaseSubtotal),
          buyerItemsSubtotal: round2(buyerItemsSubtotal),
          buyerItemsGst: round2(buyerItemsGst),
          buyerItemsTotal: round2(buyerItemsTotal),
          freightCharges: quoteWithExtras?.freightCharges ?? null,
          loadingCharges: quoteWithExtras?.loadingCharges ?? null,
          unloadingCharges: quoteWithExtras?.unloadingCharges ?? null,
          otherCharges: quoteWithExtras?.otherCharges ?? null,
          chargesSubtotal,
          chargesGstAmount,
          chargesTotal,
          dispatchDate: quoteWithExtras?.dispatchDate ?? null,
          leadTimeDays,
          buyerGrandTotal,
          totalGrossMargin,
          sentToBuyerCount: supplierLines.filter((q) => q.status === "SENT_TO_BUYER").length,
          pendingReviewCount: supplierLines.filter((q) => q.status === "PENDING_ADMIN_REVIEW").length,
          rejectedCount: supplierLines.filter((q) => q.status === "REJECTED").length,
          isCurrentlySelected: supplierLines.some((q) => q.isCurrentlySelected),
        };
      })
      .sort((a, b) => a.buyerGrandTotal - b.buyerGrandTotal);
  }, [data.items, data.quotes, data.supplierSummaries, markupEdits]);

  const lowestBuyerTotal = useMemo(() => {
    const completeOrAny = liveSupplierSummaries.filter((s) => s.rejectedCount < s.quotes.length);
    if (completeOrAny.length < 2) return null;
    return Math.min(...completeOrAny.map((s) => s.buyerGrandTotal));
  }, [liveSupplierSummaries]);

  // Group quotes by enquiry line item so competing supplier rates can be compared side-by-side
  const groupedLineItems = useMemo(() => {
    const visibleQuotes = selectedSupplierFilter
      ? data.quotes.filter((q) => q.supplierId === selectedSupplierFilter)
      : data.quotes;

    const map = new Map<
      string,
      { lineItemId: string; materialName: string; quantity: number; unit: string; quotes: AdminSupplierQuote[] }
    >();

    if (data.items) {
      for (const item of data.items) {
        map.set(item.id, {
          lineItemId: item.id,
          materialName: item.name,
          quantity: item.quantity,
          unit: item.unit,
          quotes: [],
        });
      }
    }

    for (const q of visibleQuotes) {
      const existing = map.get(q.lineItemId);
      if (existing) {
        existing.quotes.push(q);
      } else {
        map.set(q.lineItemId, {
          lineItemId: q.lineItemId,
          materialName: q.materialName,
          quantity: q.quantity,
          unit: q.unit,
          quotes: [q],
        });
      }
    }

    return Array.from(map.values())
      .filter((g) => g.quotes.length > 0 || !selectedSupplierFilter)
      .map((g) => ({
        ...g,
        quotes: [...g.quotes].sort((a, b) => a.supplierUnitPrice - b.supplierUnitPrice),
      }));
  }, [data.items, data.quotes, selectedSupplierFilter]);

  const distinctSuppliersCount = liveSupplierSummaries.length;
  const sentSuppliersCount = liveSupplierSummaries.filter((s) => s.sentToBuyerCount > 0).length;

  return (
    <div className="space-y-6">
      {message && (
        <div
          className={`rounded-lg p-4 text-sm font-medium ${
            message.type === "success"
              ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
              : "bg-rose-50 text-rose-800 border border-rose-200"
          }`}
        >
          {message.text}
        </div>
      )}

      {data.isLocked && (
        <div className="rounded-lg bg-amber-50 p-4 border border-amber-200 text-amber-900 text-sm">
          <p className="font-semibold">Order Locked</p>
          <p className="mt-1">
            {data.lockReason || "A Purchase Order has been issued or payment has already been made."} Quotations cannot
            be modified or sent.
          </p>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Supplier Quotations & Markup Review</h2>
          <p className="text-sm text-slate-500">
            Showing latest rates per supplier for each item. Compare total order values across suppliers, adjust
            markups, and approve per line item or in bulk.
          </p>
        </div>
        <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700">
          {data.quotes.length === 0
            ? "0 Quotes Received"
            : sentSuppliersCount > 0
            ? `${sentSuppliersCount} of ${distinctSuppliersCount} Supplier(s) Released (${data.quotes.length} latest line quotes)`
            : `${distinctSuppliersCount} Supplier Quote(s) Received (${data.quotes.length} latest line quotes)`}
        </span>
      </div>

      {data.quotes.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 p-8 text-center text-slate-500">
          No supplier quotations have been submitted for this enquiry yet.
        </div>
      ) : (
        <>
          {/* Section A: Order-level Supplier Comparison Summary Cards */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold uppercase tracking-wider text-slate-700">
                1. Supplier Total Order Value Comparison
              </h3>
              {selectedSupplierFilter && (
                <button
                  type="button"
                  onClick={() => setSelectedSupplierFilter(null)}
                  className="text-xs font-semibold text-blue-700 hover:underline"
                >
                  Show all {distinctSuppliersCount} suppliers in matrix
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {liveSupplierSummaries.map((sup) => {
                const isPartial = sup.totalOrderItemCount > 0 && sup.quotedItemCount < sup.totalOrderItemCount;
                const isLowest = lowestBuyerTotal !== null && sup.buyerGrandTotal === lowestBuyerTotal && sup.rejectedCount < sup.quotes.length;
                const isFiltered = selectedSupplierFilter === sup.supplierId;
                const batchSending = loadingKey === `batch:${sup.supplierId}:SEND_TO_BUYER`;
                const batchRejecting = loadingKey === `batch:${sup.supplierId}:REJECT`;
                const allRejected = sup.rejectedCount === sup.quotes.length;

                return (
                  <div
                    key={sup.supplierId}
                    className={`flex flex-col justify-between rounded-xl border p-4 transition-all ${
                      sup.isCurrentlySelected
                        ? "border-emerald-500 bg-emerald-50/20 ring-1 ring-emerald-500"
                        : isFiltered
                        ? "border-blue-500 bg-blue-50/10 ring-1 ring-blue-500"
                        : "border-slate-200 bg-white shadow-sm"
                    }`}
                  >
                    <div>
                      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 pb-3">
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-base font-bold text-slate-900">{sup.supplierName}</span>
                            {sup.isCurrentlySelected && (
                              <span className="rounded bg-emerald-600 px-2 py-0.5 text-[11px] font-bold text-white">
                                Buyer Selected
                              </span>
                            )}
                            {isLowest && (
                              <span className="rounded bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                                Lowest Total
                              </span>
                            )}
                            <span
                              className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                                isPartial
                                  ? "bg-amber-100 text-amber-800"
                                  : "bg-slate-100 text-slate-700"
                              }`}
                            >
                              {sup.quotedItemCount}/{sup.totalOrderItemCount} Items
                              {isPartial ? " (Partial)" : ""}
                            </span>
                          </div>
                          <p className="mt-1 text-xs text-slate-500">
                            {sup.latestSubmittedAt
                              ? `Latest rate: ${new Date(sup.latestSubmittedAt).toLocaleString("en-IN")}`
                              : null}
                            {sup.dispatchDate ? ` · Dispatch: ${sup.dispatchDate}` : ""}
                            {sup.leadTimeDays ? ` · Lead Time: ${sup.leadTimeDays}d` : ""}
                          </p>
                        </div>

                        <div className="text-right">
                          <span className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                            Buyer Total Value
                          </span>
                          <span className="text-xl font-extrabold text-slate-950">{fmtInr(sup.buyerGrandTotal)}</span>
                        </div>
                      </div>

                      <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
                        <div className="flex justify-between text-slate-600">
                          <span>Supplier Base (Excl. GST):</span>
                          <span className="font-semibold text-slate-900">{fmtInr(sup.supplierBaseSubtotal)}</span>
                        </div>
                        <div className="flex justify-between text-slate-600">
                          <span>Gross Margin:</span>
                          <span className="font-semibold text-emerald-700">{fmtInr(sup.totalGrossMargin)}</span>
                        </div>
                        <div className="flex justify-between text-slate-600">
                          <span>Buyer Items (Incl. GST):</span>
                          <span className="font-semibold text-slate-900">{fmtInr(sup.buyerItemsTotal)}</span>
                        </div>
                        <div className="flex justify-between text-slate-600">
                          <span>Extra Charges (Incl. GST):</span>
                          <span className="font-semibold text-slate-900">{fmtInr(sup.chargesTotal)}</span>
                        </div>
                      </div>

                      {sup.chargesSubtotal > 0 && (
                        <p className="mt-2 rounded bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-600">
                          Charges (once per order):
                          {sup.freightCharges ? ` Freight ₹${sup.freightCharges.toLocaleString("en-IN")}` : ""}
                          {sup.loadingCharges ? ` · Loading ₹${sup.loadingCharges.toLocaleString("en-IN")}` : ""}
                          {sup.unloadingCharges ? ` · Unloading ₹${sup.unloadingCharges.toLocaleString("en-IN")}` : ""}
                          {sup.otherCharges ? ` · Other ₹${sup.otherCharges.toLocaleString("en-IN")}` : ""}
                          {` (+ 18% GST ₹${sup.chargesGstAmount.toLocaleString("en-IN")})`}
                        </p>
                      )}

                      <div className="mt-2.5 flex flex-wrap gap-1.5 text-[11px]">
                        {sup.sentToBuyerCount > 0 && (
                          <span className="rounded bg-blue-100 px-2 py-0.5 font-semibold text-blue-700">
                            {sup.sentToBuyerCount} Released
                          </span>
                        )}
                        {sup.pendingReviewCount > 0 && (
                          <span className="rounded bg-amber-100 px-2 py-0.5 font-semibold text-amber-700">
                            {sup.pendingReviewCount} Pending
                          </span>
                        )}
                        {sup.rejectedCount > 0 && (
                          <span className="rounded bg-rose-100 px-2 py-0.5 font-semibold text-rose-700">
                            {sup.rejectedCount} Rejected
                          </span>
                        )}
                      </div>
                    </div>

                    {!data.isLocked && (() => {
                      const bulk = bulkMarkups[sup.supplierId] || { markupType: "PERCENT" as const, value: "" };
                      return (
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                            Bulk Markup (All Lines)
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <div className="inline-flex overflow-hidden rounded-md border border-slate-300 bg-white text-xs font-semibold">
                              <button
                                type="button"
                                disabled={loadingKey !== null}
                                onClick={() => handleBulkMarkupChange(sup.supplierId, { markupType: "PERCENT" })}
                                className={`px-2 py-1 ${
                                  bulk.markupType === "PERCENT"
                                    ? "bg-slate-900 text-white"
                                    : "text-slate-600 hover:bg-slate-100"
                                }`}
                              >
                                %
                              </button>
                              <button
                                type="button"
                                disabled={loadingKey !== null}
                                onClick={() => handleBulkMarkupChange(sup.supplierId, { markupType: "FLAT" })}
                                className={`px-2 py-1 ${
                                  bulk.markupType === "FLAT"
                                    ? "bg-slate-900 text-white"
                                    : "text-slate-600 hover:bg-slate-100"
                                }`}
                              >
                                ₹/unit
                              </button>
                            </div>
                            <input
                              type="number"
                              min="0"
                              step={bulk.markupType === "PERCENT" ? "0.1" : "1"}
                              placeholder={bulk.markupType === "PERCENT" ? "e.g. 5" : "e.g. 500"}
                              disabled={loadingKey !== null}
                              value={bulk.value}
                              onChange={(e) => handleBulkMarkupChange(sup.supplierId, { value: e.target.value })}
                              className="w-24 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-semibold text-slate-900 focus:border-slate-900 focus:outline-none disabled:bg-slate-100"
                            />
                            <button
                              type="button"
                              disabled={loadingKey !== null || bulk.value.trim() === ""}
                              onClick={() => handleApplyBulkMarkup(sup.supplierId, sup.quotes)}
                              className="rounded-md bg-slate-900 px-2.5 py-1 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                            >
                              Apply
                            </button>
                          </div>
                        </div>
                      );
                    })()}

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
                      <button
                        type="button"
                        onClick={() => setSelectedSupplierFilter(isFiltered ? null : sup.supplierId)}
                        className={`rounded-md border px-2.5 py-1 text-xs font-semibold ${
                          isFiltered
                            ? "border-blue-600 bg-blue-50 text-blue-700"
                            : "border-slate-300 text-slate-700 hover:bg-slate-50"
                        }`}
                      >
                        {isFiltered ? "Showing Only This Supplier" : "Filter Lines"}
                      </button>

                      {!data.isLocked && (
                        <div className="flex items-center gap-2">
                          {!allRejected && (
                            <button
                              type="button"
                              disabled={loadingKey !== null}
                              onClick={() => handleSupplierBatchAction(sup.supplierId, sup.quotes, "REJECT")}
                              className="rounded px-2.5 py-1 text-xs font-semibold text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                            >
                              {batchRejecting ? "Rejecting..." : "Reject All"}
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={loadingKey !== null}
                            onClick={() => handleSupplierBatchAction(sup.supplierId, sup.quotes, "SEND_TO_BUYER")}
                            className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white shadow hover:bg-emerald-700 disabled:opacity-50"
                          >
                            {batchSending
                              ? "Sending..."
                              : sup.sentToBuyerCount === sup.quotes.length && sup.quotes.length > 0
                              ? "Update & Re-send All"
                              : `Approve & Send All (${sup.quotes.length})`}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Section B: Line-by-Line Comparable Review Matrix */}
          <div className="space-y-4">
            <h3 className="text-sm font-bold uppercase tracking-wider text-slate-700">
              2. Line-Item Rate Comparison & Individual Approvals
            </h3>

            {groupedLineItems.map((group, idx) => {
              const nonRejectedPrices = group.quotes
                .filter((q) => q.status !== "REJECTED")
                .map((q) => q.supplierUnitPrice);
              const lowestLineBase =
                nonRejectedPrices.length > 1 ? Math.min(...nonRejectedPrices) : null;

              return (
                <div
                  key={group.lineItemId}
                  className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-5 py-3">
                    <div>
                      <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                        Line Item {idx + 1}
                      </span>
                      <h4 className="text-base font-bold text-slate-900">
                        {group.materialName}{" "}
                        <span className="ml-1 text-sm font-semibold text-slate-600">
                          · {group.quantity} {group.unit}
                        </span>
                      </h4>
                    </div>
                    <span className="rounded-full bg-white border border-slate-200 px-3 py-1 text-xs font-semibold text-slate-700">
                      {group.quotes.length} Supplier Quote{group.quotes.length === 1 ? "" : "s"}
                    </span>
                  </div>

                  {group.quotes.length === 0 ? (
                    <div className="p-4 text-xs text-amber-700 bg-amber-50/40">
                      No quotation submitted for this item yet.
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {group.quotes.map((quote) => {
                        const edit = getEdit(quote);
                        const subtotal = round2(edit.buyerUnitPrice * quote.quantity);
                        const gstAmount = round2((subtotal * quote.gstRatePercent) / 100);
                        const total = round2(subtotal + gstAmount);
                        const margin = round2((edit.buyerUnitPrice - quote.supplierUnitPrice) * quote.quantity);
                        const isLowestLineRate =
                          lowestLineBase !== null &&
                          quote.status !== "REJECTED" &&
                          quote.supplierUnitPrice === lowestLineBase;

                        return (
                          <div
                            key={quote.id}
                            className={`p-4 transition-colors ${
                              quote.isCurrentlySelected
                                ? "bg-emerald-50/20"
                                : quote.status === "REJECTED"
                                ? "bg-slate-50/80 opacity-65"
                                : "bg-white"
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-3">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-bold text-slate-900">{quote.supplierName}</span>
                                {isLowestLineRate && (
                                  <span className="rounded bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                                    Lowest Base Rate
                                  </span>
                                )}
                                {quote.isCurrentlySelected && (
                                  <span className="rounded bg-emerald-600 px-2 py-0.5 text-[11px] font-bold text-white">
                                    Buyer Selected
                                  </span>
                                )}
                                {quote.status === "SENT_TO_BUYER" && !quote.isCurrentlySelected && (
                                  <span className="rounded bg-blue-100 px-2 py-0.5 text-[11px] font-semibold text-blue-700">
                                    Released to Buyer
                                  </span>
                                )}
                                {quote.status === "PENDING_ADMIN_REVIEW" && (
                                  <span className="rounded bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-700">
                                    Pending Admin Review
                                  </span>
                                )}
                                {quote.status === "REJECTED" && (
                                  <span className="rounded bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-700">
                                    Rejected
                                  </span>
                                )}
                                {round2(edit.buyerUnitPrice - quote.supplierUnitPrice) <= 0 && quote.status !== "REJECTED" && (
                                  <span className="rounded bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 border border-amber-200">
                                    ₹0 Markup
                                  </span>
                                )}
                                <span className="text-xs text-slate-400">
                                  · {new Date(quote.createdAt).toLocaleString("en-IN")}
                                </span>
                              </div>

                              <div className="text-right">
                                <span className="text-[11px] uppercase tracking-wide text-slate-500">
                                  Supplier Base Rate:{" "}
                                </span>
                                <span className="text-sm font-bold text-slate-900">
                                  ₹{quote.supplierUnitPrice.toLocaleString("en-IN")}/{quote.unit}
                                </span>
                              </div>
                            </div>

                            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
                              <div>
                                <div className="flex items-center justify-between gap-2">
                                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                                    {edit.markupType === "FLAT" ? `Flat Markup (₹/${quote.unit})` : "Markup %"}
                                  </label>
                                  <div className="inline-flex overflow-hidden rounded border border-slate-300 bg-white text-[11px] font-semibold">
                                    <button
                                      type="button"
                                      disabled={data.isLocked || loadingKey !== null}
                                      onClick={() => handleMarkupModeChange(quote, "PERCENT")}
                                      className={`px-1.5 py-0.5 ${
                                        edit.markupType === "PERCENT"
                                          ? "bg-slate-900 text-white"
                                          : "text-slate-600 hover:bg-slate-100"
                                      }`}
                                    >
                                      %
                                    </button>
                                    <button
                                      type="button"
                                      disabled={data.isLocked || loadingKey !== null}
                                      onClick={() => handleMarkupModeChange(quote, "FLAT")}
                                      className={`px-1.5 py-0.5 ${
                                        edit.markupType === "FLAT"
                                          ? "bg-slate-900 text-white"
                                          : "text-slate-600 hover:bg-slate-100"
                                      }`}
                                    >
                                      ₹/{quote.unit}
                                    </button>
                                  </div>
                                </div>
                                <input
                                  type="number"
                                  step={edit.markupType === "FLAT" ? "1" : "0.1"}
                                  min="0"
                                  disabled={data.isLocked || loadingKey !== null}
                                  value={edit.markupType === "FLAT" ? edit.markupAmount : edit.markupPercent}
                                  onChange={(e) => {
                                    const parsed = parseFloat(e.target.value) || 0;
                                    if (edit.markupType === "FLAT") {
                                      handleFlatMarkupChange(quote, parsed);
                                    } else {
                                      handleMarkupPercentChange(quote, parsed);
                                    }
                                  }}
                                  className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm font-semibold text-slate-900 focus:border-slate-900 focus:outline-none disabled:bg-slate-100"
                                />
                                <span className="mt-0.5 block text-[11px] text-slate-500">
                                  {edit.markupType === "FLAT"
                                    ? `+${edit.markupPercent}% (${fmtInr(edit.markupAmount)}/${quote.unit})`
                                    : `+${fmtInr(edit.markupAmount)}/${quote.unit}`}
                                </span>
                              </div>

                              <div>
                                <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                                  Buyer Price (₹/{quote.unit})
                                </label>
                                <input
                                  type="number"
                                  step="0.5"
                                  min="0"
                                  disabled={data.isLocked || loadingKey !== null}
                                  value={edit.buyerUnitPrice}
                                  onChange={(e) => handleBuyerUnitPriceChange(quote, parseFloat(e.target.value) || 0)}
                                  className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm font-bold text-slate-900 focus:border-slate-900 focus:outline-none disabled:bg-slate-100"
                                />
                              </div>

                              <div>
                                <span className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                                  Subtotal & GST ({quote.gstRatePercent}%)
                                </span>
                                <p className="mt-1.5 text-sm font-semibold text-slate-700">{fmtInr(subtotal)}</p>
                                <span className="text-[11px] text-slate-400">+ GST {fmtInr(gstAmount)}</span>
                              </div>

                              <div>
                                <span className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                                  Line Total (Incl. GST)
                                </span>
                                <p className="mt-1 text-base font-extrabold text-slate-950">{fmtInr(total)}</p>
                                <span className="text-[11px] text-emerald-700">Margin: {fmtInr(margin)}</span>
                              </div>

                              <div className="flex flex-col justify-between gap-2">
                                <input
                                  type="text"
                                  placeholder="Internal admin note..."
                                  disabled={data.isLocked || loadingKey !== null}
                                  value={edit.adminNotes}
                                  onChange={(e) => handleNotesChange(quote.id, e.target.value)}
                                  className="w-full rounded border border-slate-200 px-2.5 py-1 text-xs text-slate-700 focus:border-slate-900 focus:outline-none disabled:bg-slate-100"
                                />
                                {!data.isLocked && (
                                  <div className="flex items-center justify-end gap-1.5">
                                    {quote.status !== "REJECTED" && (
                                      <button
                                        type="button"
                                        disabled={loadingKey !== null}
                                        onClick={() => handleReviewAction(quote, "REJECT")}
                                        className="rounded px-2.5 py-1 text-xs font-semibold text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                                      >
                                        Reject
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      disabled={loadingKey !== null}
                                      onClick={() => handleReviewAction(quote, "SEND_TO_BUYER")}
                                      className="rounded-lg bg-emerald-600 px-3 py-1 text-xs font-bold text-white shadow hover:bg-emerald-700 disabled:opacity-50"
                                    >
                                      {loadingKey === quote.id
                                        ? "Saving..."
                                        : quote.status === "SENT_TO_BUYER"
                                        ? "Update & Re-send"
                                        : "Approve & Send"}
                                    </button>
                                  </div>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {zeroMarkupConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="zero-markup-dialog-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
        >
          <div className="w-full max-w-lg rounded-xl border border-amber-200 bg-white p-5 shadow-xl">
            <div className="flex items-start gap-3">
              <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-amber-100 text-sm font-bold text-amber-800">
                !
              </div>
              <div className="min-w-0 flex-1">
                <h3 id="zero-markup-dialog-title" className="text-base font-bold text-slate-900">
                  Confirm Sending Quote With ₹0 Markup
                </h3>
                <p className="mt-1 text-sm text-slate-600">
                  {zeroMarkupConfirm.kind === "single"
                    ? `You are about to release "${zeroMarkupConfirm.quote.materialName}" (${zeroMarkupConfirm.quote.supplierName}) to the buyer without any markup above the supplier rate.`
                    : `${zeroMarkupConfirm.zeroQuotes.length} of ${zeroMarkupConfirm.quotes.length} line item(s) from ${zeroMarkupConfirm.quotes[0]?.supplierName ?? "this supplier"} have ₹0 markup above the supplier rate.`}
                </p>

                <ul className="mt-3 max-h-48 space-y-1.5 overflow-y-auto rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-xs text-amber-950">
                  {zeroMarkupConfirm.zeroQuotes.map((q) => {
                    const edit = getEdit(q);
                    return (
                      <li key={q.id} className="flex items-center justify-between gap-2">
                        <span className="font-semibold">{q.materialName}</span>
                        <span className="shrink-0">
                          Supplier ₹{q.supplierUnitPrice.toLocaleString("en-IN")}/{q.unit} → Buyer ₹
                          {edit.buyerUnitPrice.toLocaleString("en-IN")}/{q.unit}
                        </span>
                      </li>
                    );
                  })}
                </ul>

                <div className="mt-4 flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setZeroMarkupConfirm(null)}
                    className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Go Back & Add Markup
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const pending = zeroMarkupConfirm;
                      setZeroMarkupConfirm(null);
                      if (pending.kind === "single") {
                        await submitReviewAction(pending.quote, "SEND_TO_BUYER");
                      } else {
                        await submitSupplierBatchAction(pending.supplierId, pending.quotes, "SEND_TO_BUYER");
                      }
                    }}
                    className="rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-amber-700"
                  >
                    Send Anyway (₹0 Markup)
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
