"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { resolveBuyerBilledLineRate } from "@matsrc/db/lib/markup-calculation";
import { adminApiPatch, adminApiPost } from "@/lib/api-client";
import { SupplierPaymentPanel } from "./SupplierPaymentPanel";

type LineItem = {
  id: string;
  orderItemId: string;
  productName: string | null;
  // Unit display/validation (audit fix). `orderUnitLabel` is the frozen
  // snapshot taken when this line was last reviewed; `unitConfirmed` is
  // the admin's explicit per-line acknowledgment, required before the
  // invoice can be confirmed (see the server-side confirm() guard).
  orderUnitLabel: string | null;
  unitConfirmed: boolean;
  originalQuantity: number;
  originalUnitPrice: number;
  actualQuantity: number;
  approvedUnitPrice: number;
  supplierInvoicedUnitPrice: number | null;
  rateDiscrepancy: boolean;
  applyMarkup?: boolean;
  markupPercent?: number | null;
  markupAmount?: number | null;
  taxRatePercent: number | null;
  lineSubtotal: number;
  lineTaxAmount: number;
  lineTotal: number;
};

type OrderItemRef = {
  id: string;
  productName: string | null;
  unitLabel: string | null;
  quantity: number;
  unitPrice: number;
  supplierUnitPrice?: number | null;
  markupPercent?: number | null;
  markupAmount?: number | null;
  taxRatePercent: number | null;
};

type SupplierInvoiceDetail = {
  id: string;
  orderId: string;
  enquiryId: string;
  orderNumber: string | null;
  supplier: { id: string; companyName: string } | null;
  purchaseOrder: { id: string; poNumber: string } | null;
  status: "PENDING_REVIEW" | "REJECTED" | "CONFIRMED";
  fileName: string;
  supplierInvoiceNumber: string | null;
  supplierInvoiceDate: string | null;
  uploadedAt: string;
  hasDiscrepancy: boolean;
  discrepancyNotes: string | null;
  rejectionReason: string | null;
  confirmedAt: string | null;
  freightChargeAmount: number;
  otherChargesAmount: number;
  discountAmount: number;
  roundingAdjustment: number;
  paymentDueDays?: number | null;
  confirmedTaxableValue: number | null;
  confirmedTaxAmount: number | null;
  confirmedTotalAmount: number | null;
  supplierFreightChargeAmount?: number;
  supplierOtherChargesAmount?: number;
  supplierDiscountAmount?: number;
  supplierRoundingAdjustment?: number;
  supplierConfirmedTaxableValue?: number | null;
  supplierConfirmedTaxAmount?: number | null;
  supplierConfirmedTotalAmount?: number | null;
  isIntraState?: boolean;
  buyerInvoice?: {
    id: string;
    invoiceNumber: string;
    status: string;
    taxableValue: number;
    taxAmount: number;
    roundingAdjustment: number;
    totalAmount: number;
  } | null;
  fileUrl: string;
  orderItems: OrderItemRef[];
  lineItems: LineItem[];
};

type LineDraft = {
  orderItemId: string;
  productName: string | null;
  unitLabel: string | null;
  originalQuantity: number;
  originalUnitPrice: number;
  actualQuantity: string;
  supplierInvoicedUnitPrice: string;
  approvedUnitPriceOverride: string;
  applyMarkup: boolean;
  markupPercent: number | null;
  orderBuyerUnitPrice: number;
  orderSupplierUnitPrice: number | null;
  orderMarkupAmount: number | null;
  // Unit-of-measure validation (audit fix): the admin's explicit, per-line
  // acknowledgment that actualQuantity above is genuinely expressed in
  // unitLabel's unit. Re-initialized to the PREVIOUSLY saved value (never
  // defaulted back to true) so editing actualQuantity after a prior
  // confirmation attempt doesn't silently carry forward an unrelated
  // acknowledgment.
  unitConfirmed: boolean;
};

function getDraftBuyerRate(d: LineDraft) {
  const override = parseFloat(d.approvedUnitPriceOverride);
  const baseRate = !Number.isNaN(override) && override >= 0 ? override : d.originalUnitPrice;
  const resolved = resolveBuyerBilledLineRate({
    approvedUnitPrice: baseRate,
    applyMarkup: d.applyMarkup,
    orderBuyerUnitPrice: d.orderBuyerUnitPrice,
    orderSupplierUnitPrice: d.orderSupplierUnitPrice,
    orderMarkupPercent: d.markupPercent,
    orderMarkupAmount: d.orderMarkupAmount,
  });
  return { baseRate, ...resolved };
}

function buildInitialDrafts(invoice: SupplierInvoiceDetail): LineDraft[] {
  if (invoice.lineItems.length > 0) {
    return invoice.lineItems.map((li) => {
      const matchingOrderItem = invoice.orderItems.find((oi) => oi.id === li.orderItemId);
      return {
        orderItemId: li.orderItemId,
        productName: li.productName,
        unitLabel: li.orderUnitLabel,
        originalQuantity: li.originalQuantity,
        originalUnitPrice: li.originalUnitPrice,
        actualQuantity: String(li.actualQuantity),
        supplierInvoicedUnitPrice: li.supplierInvoicedUnitPrice !== null ? String(li.supplierInvoicedUnitPrice) : "",
        approvedUnitPriceOverride: li.rateDiscrepancy ? String(li.approvedUnitPrice) : "",
        applyMarkup: li.applyMarkup !== false,
        markupPercent: li.markupPercent ?? matchingOrderItem?.markupPercent ?? null,
        orderBuyerUnitPrice: matchingOrderItem?.unitPrice ?? li.originalUnitPrice,
        orderSupplierUnitPrice: matchingOrderItem?.supplierUnitPrice ?? li.originalUnitPrice,
        orderMarkupAmount: li.markupAmount ?? matchingOrderItem?.markupAmount ?? null,
        unitConfirmed: li.unitConfirmed,
      };
    });
  }
  // No review exists yet — seed the form from the order's own line items,
  // defaulting actualQuantity to the originally ordered quantity (the
  // common "nothing changed" case) so the admin only needs to edit the
  // lines that actually differ. unitConfirmed always starts false — never
  // pre-ticked — since nothing has been reviewed yet.
  return invoice.orderItems.map((item) => ({
    orderItemId: item.id,
    productName: item.productName,
    unitLabel: item.unitLabel,
    originalQuantity: item.quantity,
    originalUnitPrice: item.supplierUnitPrice ?? item.unitPrice,
    actualQuantity: String(item.quantity),
    supplierInvoicedUnitPrice: "",
    approvedUnitPriceOverride: "",
    applyMarkup: true,
    markupPercent: item.markupPercent ?? null,
    orderBuyerUnitPrice: item.unitPrice,
    orderSupplierUnitPrice: item.supplierUnitPrice ?? null,
    orderMarkupAmount: item.markupAmount ?? null,
    unitConfirmed: false,
  }));
}

export function SupplierInvoiceReview({ invoice }: { invoice: SupplierInvoiceDetail }) {
  const router = useRouter();
  const [drafts, setDrafts] = useState<LineDraft[]>(() => buildInitialDrafts(invoice));
  const [freightChargeAmount, setFreightChargeAmount] = useState(String(invoice.freightChargeAmount || 0));
  const [otherChargesAmount, setOtherChargesAmount] = useState(String(invoice.otherChargesAmount || 0));
  const [discountAmount, setDiscountAmount] = useState(String(invoice.discountAmount || 0));
  const [roundingAdjustment, setRoundingAdjustment] = useState(String(invoice.roundingAdjustment || 0));
  const [supplierFreightChargeAmount, setSupplierFreightChargeAmount] = useState(
    String(invoice.supplierFreightChargeAmount ?? invoice.freightChargeAmount ?? 0)
  );
  const [supplierOtherChargesAmount, setSupplierOtherChargesAmount] = useState(
    String(invoice.supplierOtherChargesAmount ?? invoice.otherChargesAmount ?? 0)
  );
  const [supplierDiscountAmount, setSupplierDiscountAmount] = useState(
    String(invoice.supplierDiscountAmount ?? invoice.discountAmount ?? 0)
  );
  const [supplierRoundingAdjustment, setSupplierRoundingAdjustment] = useState(
    String(invoice.supplierRoundingAdjustment ?? invoice.roundingAdjustment ?? 0)
  );
  const [paymentDueDays, setPaymentDueDays] = useState(String(invoice.paymentDueDays ?? 0));
  const [discrepancyNotes, setDiscrepancyNotes] = useState(invoice.discrepancyNotes ?? "");
  const [rejectionReason, setRejectionReason] = useState("");
  const [showRejectForm, setShowRejectForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const readOnly = invoice.status === "CONFIRMED";

  const anyDiscrepancy = useMemo(
    () =>
      drafts.some((d) => {
        const invoiced = parseFloat(d.supplierInvoicedUnitPrice);
        return !Number.isNaN(invoiced) && Math.abs(invoiced - d.originalUnitPrice) > 0.01;
      }),
    [drafts]
  );

  // Unit-of-measure validation (audit fix): mirrors the server-side
  // confirm() guard client-side so the admin sees why Confirm is disabled
  // rather than discovering it only after a failed request — the
  // AUTHORITATIVE enforcement remains server-side (SupplierInvoicesService
  // .confirm), this is purely a UX convenience.
  const allUnitsConfirmed = useMemo(() => drafts.every((d) => d.unitConfirmed), [drafts]);

  const livePreview = useMemo(() => {
    const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
    const isIntraState = invoice.isIntraState !== false;
    const calcTaxForBase = (taxable: number, taxRatePercent: number) => {
      if (isIntraState) {
        const half = round2(taxable * (taxRatePercent / 200));
        return round2(half + half);
      }
      return round2(taxable * (taxRatePercent / 100));
    };

    // Supplier settlement totals (Buildohub -> Supplier)
    const linesTaxable = drafts.reduce((sum, d) => {
      const qty = parseFloat(d.actualQuantity) || 0;
      const invoicedRate = parseFloat(d.supplierInvoicedUnitPrice);
      const supplierSettlementRate = !Number.isNaN(invoicedRate) && invoicedRate > 0 ? invoicedRate : d.originalUnitPrice;
      return round2(sum + round2(qty * supplierSettlementRate));
    }, 0);
    const linesTax = drafts.reduce((sum, d, i) => {
      const qty = parseFloat(d.actualQuantity) || 0;
      const invoicedRate = parseFloat(d.supplierInvoicedUnitPrice);
      const supplierSettlementRate = !Number.isNaN(invoicedRate) && invoicedRate > 0 ? invoicedRate : d.originalUnitPrice;
      const itemTaxRate = invoice.lineItems[i]?.taxRatePercent ?? invoice.orderItems[i]?.taxRatePercent ?? 18;
      return round2(sum + round2(qty * supplierSettlementRate * (itemTaxRate / 100)));
    }, 0);

    // Final buyer-billed totals (Buildohub -> Buyer, matching InvoicesService.generate)
    const buyerLinesTaxable = drafts.reduce((sum, d) => {
      const qty = parseFloat(d.actualQuantity) || 0;
      const { buyerUnitPrice } = getDraftBuyerRate(d);
      return round2(sum + round2(qty * buyerUnitPrice));
    }, 0);
    const buyerLinesTax = drafts.reduce((sum, d, i) => {
      const qty = parseFloat(d.actualQuantity) || 0;
      const { buyerUnitPrice } = getDraftBuyerRate(d);
      const itemTaxRate = invoice.lineItems[i]?.taxRatePercent ?? invoice.orderItems[i]?.taxRatePercent ?? 18;
      return round2(sum + calcTaxForBase(round2(qty * buyerUnitPrice), itemTaxRate));
    }, 0);

    const freight = parseFloat(freightChargeAmount) || 0;
    const other = parseFloat(otherChargesAmount) || 0;
    const discount = parseFloat(discountAmount) || 0;
    const rounding = parseFloat(roundingAdjustment) || 0;

    const buyerFreightTax = freight > 0 ? calcTaxForBase(freight, 18) : 0;
    const buyerOtherTax = other > 0 ? calcTaxForBase(other, 18) : 0;
    const buyerTaxableValue = round2(buyerLinesTaxable + freight + other - discount);
    const buyerTotalTax = round2(buyerLinesTax + buyerFreightTax + buyerOtherTax);
    const buyerUnroundedTotal = round2(buyerTaxableValue + buyerTotalTax);
    const buyerFinalInvoiceTotal = Math.round(buyerUnroundedTotal);
    const buyerRoundingAmount = round2(buyerFinalInvoiceTotal - buyerUnroundedTotal);

    const supFreight = parseFloat(supplierFreightChargeAmount) || 0;
    const supOther = parseFloat(supplierOtherChargesAmount) || 0;
    const supDiscount = parseFloat(supplierDiscountAmount) || 0;
    const supRounding = parseFloat(supplierRoundingAdjustment) || 0;
    const supNetAdjustment = supFreight + supOther - supDiscount;
    const supAdjustmentTax = supNetAdjustment > 0 ? round2(supNetAdjustment * 0.18) : 0;
    const supTaxableValue = round2(linesTaxable + supNetAdjustment);
    const supTotalTax = round2(linesTax + supAdjustmentTax);
    const supTotalAmount = round2(supTaxableValue + supTotalTax + supRounding);

    return {
      linesTaxable,
      linesTax,
      freight,
      other,
      discount,
      rounding,
      buyerLinesTaxable,
      buyerTaxableValue,
      buyerTotalTax,
      buyerRoundingAmount,
      buyerFinalInvoiceTotal,
      supFreight,
      supOther,
      supDiscount,
      supNetAdjustment,
      supAdjustmentTax,
      supTaxableValue,
      supTotalTax,
      supRounding,
      supTotalAmount,
    };
  }, [
    drafts,
    freightChargeAmount,
    otherChargesAmount,
    discountAmount,
    roundingAdjustment,
    supplierFreightChargeAmount,
    supplierOtherChargesAmount,
    supplierDiscountAmount,
    supplierRoundingAdjustment,
    invoice,
  ]);

  function updateDraft(index: number, patch: Partial<LineDraft>) {
    setDrafts((prev) => prev.map((d, i) => (i === index ? { ...d, ...patch } : d)));
  }

  async function saveReview() {
    setError(null);
    setSaving(true);
    try {
      await adminApiPatch(`/admin/supplier-invoices/${invoice.id}/review`, {
        lines: drafts.map((d) => ({
          orderItemId: d.orderItemId,
          actualQuantity: parseFloat(d.actualQuantity),
          supplierInvoicedUnitPrice: d.supplierInvoicedUnitPrice ? parseFloat(d.supplierInvoicedUnitPrice) : null,
          approvedUnitPriceOverride: d.approvedUnitPriceOverride ? parseFloat(d.approvedUnitPriceOverride) : null,
          applyMarkup: d.applyMarkup,
          unitConfirmed: d.unitConfirmed,
        })),
        freightChargeAmount: parseFloat(freightChargeAmount) || 0,
        otherChargesAmount: parseFloat(otherChargesAmount) || 0,
        discountAmount: parseFloat(discountAmount) || 0,
        roundingAdjustment: parseFloat(roundingAdjustment) || 0,
        supplierFreightChargeAmount: parseFloat(supplierFreightChargeAmount) || 0,
        supplierOtherChargesAmount: parseFloat(supplierOtherChargesAmount) || 0,
        supplierDiscountAmount: parseFloat(supplierDiscountAmount) || 0,
        supplierRoundingAdjustment: parseFloat(supplierRoundingAdjustment) || 0,
        paymentDueDays: parseInt(paymentDueDays, 10) >= 0 ? parseInt(paymentDueDays, 10) : 0,
        discrepancyNotes: discrepancyNotes || null,
      });
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save review");
    } finally {
      setSaving(false);
    }
  }

  async function confirmInvoice() {
    setError(null);
    setSaving(true);
    try {
      await adminApiPost(`/admin/supplier-invoices/${invoice.id}/confirm`);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to confirm invoice");
    } finally {
      setSaving(false);
    }
  }

  async function rejectInvoice() {
    if (!rejectionReason.trim()) {
      setError("Please enter a rejection reason");
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await adminApiPatch(`/admin/supplier-invoices/${invoice.id}/reject`, { reason: rejectionReason.trim() });
      setShowRejectForm(false);
      setRejectionReason("");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reject invoice");
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="space-y-4">
      <section className="panel p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-lg font-bold text-slate-950">Order #{invoice.orderNumber ?? invoice.enquiryId}</p>
            <p className="text-sm text-slate-600">{invoice.supplier?.companyName ?? "Unknown supplier"}</p>
            {invoice.purchaseOrder ? <p className="text-xs text-slate-500">PO {invoice.purchaseOrder.poNumber}</p> : null}
          </div>
          <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-bold text-slate-700">
            {invoice.status.replace("_", " ")}
          </span>
        </div>

        <div className="mt-3 flex flex-wrap gap-2">
          <a
            href={`/api/admin/supplier-invoices/${invoice.id}/file`}
            target="_blank"
            rel="noreferrer"
            className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700"
          >
            View Uploaded Invoice ({invoice.fileName})
          </a>
        </div>

        {invoice.supplierInvoiceNumber ? (
          <p className="mt-2 text-xs text-slate-500">
            Supplier ref: {invoice.supplierInvoiceNumber}
            {invoice.supplierInvoiceDate ? ` · ${new Date(invoice.supplierInvoiceDate).toLocaleDateString("en-IN")}` : ""}
          </p>
        ) : null}

        {invoice.status === "REJECTED" && invoice.rejectionReason ? (
          <p className="mt-2 text-xs italic text-rose-700">Rejected: {invoice.rejectionReason}</p>
        ) : null}
      </section>

      {error ? <p className="text-sm font-semibold text-red-700">{error}</p> : null}

      <section className="panel p-4">
        <h3 className="text-lg font-bold text-slate-950">Line Items — Actual Invoiced Quantities</h3>
        <p className="mt-1 text-sm text-slate-600">
          Enter the ACTUAL invoiced quantity/weight from the supplier&apos;s invoice for each line. The agreed rate is
          used automatically unless you explicitly approve a different rate below.
        </p>

        <div className="mt-3 space-y-3">
          {drafts.map((d, i) => (
            <div key={d.orderItemId} className="rounded-xl border border-slate-200 p-3">
              <p className="text-sm font-bold text-slate-900">{d.productName ?? "Product"}</p>
              <p className="text-xs text-slate-500">
                Ordered: {d.originalQuantity} {d.unitLabel ?? "(unit not recorded)"} × ₹
                {d.originalUnitPrice.toLocaleString("en-IN")}
              </p>
              <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
                <label className="text-xs font-semibold text-slate-600">
                  Actual Quantity/Weight ({d.unitLabel ?? "unit not recorded"})
                  <input
                    disabled={readOnly}
                    value={d.actualQuantity}
                    onChange={(e) => updateDraft(i, { actualQuantity: e.target.value, unitConfirmed: false })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1 text-sm"
                    type="number"
                    step="0.001"
                  />
                  <span className="block text-[11px] text-slate-400 mt-0.5">Quantity from physical invoice</span>
                </label>

                <label className="text-xs font-semibold text-slate-600">
                  Supplier-Invoiced Rate (if different)
                  <input
                    disabled={readOnly}
                    value={d.supplierInvoicedUnitPrice}
                    onChange={(e) => updateDraft(i, { supplierInvoicedUnitPrice: e.target.value })}
                    placeholder={`Agreed PO: ₹${d.originalUnitPrice.toLocaleString("en-IN")}`}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1 text-sm"
                    type="number"
                    step="0.01"
                  />
                  <span className="block text-[11px] text-slate-400 mt-0.5">Rate supplier billed Buildohub</span>
                </label>

                <div className="flex flex-col justify-between">
                  <label className="text-xs font-semibold text-slate-600">
                    Approved Rate Override
                    <input
                      disabled={readOnly}
                      value={d.approvedUnitPriceOverride}
                      onChange={(e) => updateDraft(i, { approvedUnitPriceOverride: e.target.value })}
                      placeholder={`Default: ₹${d.originalUnitPrice.toLocaleString("en-IN")}`}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1 text-sm"
                      type="number"
                      step="0.01"
                    />
                    <span className="block text-[11px] text-slate-400 mt-0.5">Base rate used for buyer billing</span>
                  </label>

                  {/* Markup control checkbox */}
                  <label className="mt-1.5 flex items-center gap-2 text-xs font-semibold text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5">
                    <input
                      type="checkbox"
                      disabled={readOnly}
                      checked={d.applyMarkup}
                      onChange={(e) => updateDraft(i, { applyMarkup: e.target.checked })}
                      className="rounded text-blue-600 focus:ring-blue-500"
                    />
                    <span>
                      Apply Markup{d.markupPercent != null ? ` (${d.markupPercent}%)` : ""}
                    </span>
                  </label>
                </div>
              </div>

              {/* Live buyer rate calculation preview */}
              <div className="mt-2 flex items-center justify-between text-xs bg-blue-50/60 border border-blue-100 rounded-lg px-3 py-1.5 text-blue-900">
                <span>
                  <strong>Buyer Billed Rate:</strong>{" "}
                  {(() => {
                    const { baseRate, buyerUnitPrice, markupPercent, markupAmount } = getDraftBuyerRate(d);
                    const percentDerived = Math.round((baseRate * (1 + markupPercent / 100) + Number.EPSILON) * 100) / 100;
                    const isFlatLabel =
                      d.applyMarkup &&
                      markupAmount > 0 &&
                      Math.abs(buyerUnitPrice - percentDerived) > 0.01;
                    return `₹${buyerUnitPrice.toLocaleString("en-IN")} / ${d.unitLabel ?? "unit"} ${
                      !d.applyMarkup || markupAmount === 0
                        ? "(Flat base rate, no markup)"
                        : isFlatLabel
                          ? `(Base ₹${baseRate.toLocaleString("en-IN")} + ₹${markupAmount.toLocaleString("en-IN")} flat markup)`
                          : `(Base ₹${baseRate.toLocaleString("en-IN")} + ${markupPercent}% markup)`
                    }`;
                  })()}
                </span>
                <span>
                  <strong>Supplier Settlement Rate:</strong>{" "}
                  {(() => {
                    const invoiced = parseFloat(d.supplierInvoicedUnitPrice);
                    const rate = !Number.isNaN(invoiced) && invoiced > 0 ? invoiced : d.originalUnitPrice;
                    return `₹${rate.toLocaleString("en-IN")} / ${d.unitLabel ?? "unit"}`;
                  })()}
                </span>
              </div>

              {/* Unit-of-measure validation (audit fix): there is no
                  automatic way to detect a genuine unit mismatch (e.g. the
                  supplier's invoice is in tonnes while the order was
                  placed in kg) from an opaque uploaded document — the
                  admin must explicitly check the file and confirm the
                  quantity above uses the SAME unit as the order before
                  this line counts as reviewed for confirmation. */}
              <label className="mt-2 flex items-center gap-2 text-xs font-semibold text-slate-700">
                <input
                  type="checkbox"
                  disabled={readOnly}
                  checked={d.unitConfirmed}
                  onChange={(e) => updateDraft(i, { unitConfirmed: e.target.checked })}
                />
                I confirm the actual quantity above is in {d.unitLabel ?? "the same unit as the order"}, matching the
                supplier&apos;s invoice
              </label>
            </div>
          ))}
        </div>

        {anyDiscrepancy ? (
          <div className="mt-3 rounded-lg bg-orange-50 p-3">
            <p className="text-xs font-bold text-orange-700">
              A supplier-invoiced rate differs from the agreed order rate on one or more lines. Enter an explicit
              Approved Rate Override to accept the new rate, or leave blank to keep the agreed rate.
            </p>
            <label className="mt-2 block text-xs font-semibold text-orange-700">
              Discrepancy notes
              <textarea
                disabled={readOnly}
                value={discrepancyNotes}
                onChange={(e) => setDiscrepancyNotes(e.target.value)}
                rows={2}
                className="mt-1 w-full rounded-lg border border-orange-300 px-2 py-1 text-sm"
              />
            </label>
          </div>
        ) : null}

        <div className="mt-4 space-y-4">
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/30 p-3">
            <p className="text-xs font-bold text-emerald-950">
              Supplier Invoice Charges — Payable to Supplier (excl. GST — 18% GST added):
            </p>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <label className="text-xs font-semibold text-slate-600">
                Supplier Freight (excl. GST)
                <input
                  disabled={readOnly}
                  value={supplierFreightChargeAmount}
                  onChange={(e) => setSupplierFreightChargeAmount(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm"
                  type="number"
                  min="0"
                />
              </label>
              <label className="text-xs font-semibold text-slate-600">
                Supplier Loading / Other (excl. GST)
                <input
                  disabled={readOnly}
                  value={supplierOtherChargesAmount}
                  onChange={(e) => setSupplierOtherChargesAmount(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm"
                  type="number"
                  min="0"
                />
              </label>
              <label className="text-xs font-semibold text-slate-600">
                Supplier Discount
                <input
                  disabled={readOnly}
                  value={supplierDiscountAmount}
                  onChange={(e) => setSupplierDiscountAmount(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm"
                  type="number"
                  min="0"
                />
              </label>
              <label className="text-xs font-semibold text-slate-600">
                Supplier Rounding
                <input
                  disabled={readOnly}
                  value={supplierRoundingAdjustment}
                  onChange={(e) => setSupplierRoundingAdjustment(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm"
                  type="number"
                  step="0.01"
                />
              </label>
            </div>
          </div>

          <div>
            <p className="text-xs font-semibold text-slate-700">
              Buyer Billed Charges — Charged to Buyer (excl. GST — 18% GST will be added):
            </p>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-5">
              <label className="text-xs font-semibold text-slate-600">
                Buyer Freight (excl. GST)
                <input
                  disabled={readOnly}
                  value={freightChargeAmount}
                  onChange={(e) => setFreightChargeAmount(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1 text-sm"
                  type="number"
                />
              </label>
              <label className="text-xs font-semibold text-slate-600">
                Buyer Loading / Other (excl. GST)
                <input
                  disabled={readOnly}
                  value={otherChargesAmount}
                  onChange={(e) => setOtherChargesAmount(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1 text-sm"
                  type="number"
                />
              </label>
              <label className="text-xs font-semibold text-slate-600">
                Buyer Discount
                <input
                  disabled={readOnly}
                  value={discountAmount}
                  onChange={(e) => setDiscountAmount(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1 text-sm"
                  type="number"
                />
              </label>
              <label className="text-xs font-semibold text-slate-600">
                Buyer Rounding
                <input
                  disabled={readOnly}
                  value={roundingAdjustment}
                  onChange={(e) => setRoundingAdjustment(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1 text-sm"
                  type="number"
                  step="0.01"
                />
              </label>
              <label className="text-xs font-semibold text-slate-600">
                Buyer Payment Due Terms (Days)
                <input
                  disabled={readOnly}
                  value={paymentDueDays}
                  onChange={(e) => setPaymentDueDays(e.target.value)}
                  placeholder="0 for Immediate"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1 text-sm font-medium"
                  type="number"
                  min="0"
                />
                <span className="block text-[10px] text-slate-500 mt-0.5">
                  {parseInt(paymentDueDays, 10) > 0 ? `${paymentDueDays} day(s) from invoice date` : "Immediate payment required"}
                </span>
              </label>
            </div>
          </div>
        </div>

        {/* Live Calculation Preview */}
        <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs text-slate-700 space-y-2">
          <div>
            <p className="font-semibold text-emerald-900">Supplier Payable Summary (Buildohub → Supplier)</p>
            <div className="mt-1 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
              <div>Items Subtotal: ₹{livePreview.linesTaxable.toLocaleString("en-IN")}</div>
              {livePreview.supFreight > 0 ? <div>Supplier Freight (excl. GST): ₹{livePreview.supFreight.toLocaleString("en-IN")}</div> : null}
              {livePreview.supOther > 0 ? <div>Supplier Loading / Other (excl. GST): ₹{livePreview.supOther.toLocaleString("en-IN")}</div> : null}
              {livePreview.supDiscount > 0 ? <div>Supplier Discount: -₹{livePreview.supDiscount.toLocaleString("en-IN")}</div> : null}
              <div className="font-medium text-slate-900">Supplier Taxable Value: ₹{livePreview.supTaxableValue.toLocaleString("en-IN")}</div>
              <div>Items GST: ₹{livePreview.linesTax.toLocaleString("en-IN")}</div>
              {livePreview.supNetAdjustment > 0 ? (
                <div>GST on Supplier Adjustments (@18%): ₹{livePreview.supAdjustmentTax.toLocaleString("en-IN")}</div>
              ) : null}
              <div className="font-medium text-slate-900">Supplier Total GST: ₹{livePreview.supTotalTax.toLocaleString("en-IN")}</div>
              {livePreview.supRounding !== 0 ? (
                <div>Rounding: {livePreview.supRounding > 0 ? "+" : "-"}₹{Math.abs(livePreview.supRounding).toLocaleString("en-IN")}</div>
              ) : null}
            </div>
            <p className="mt-1.5 text-sm font-bold text-emerald-950">
              {invoice.supplierConfirmedTotalAmount != null ? "Confirmed Payable to Supplier: " : "Estimated Payable to Supplier: "}
              ₹{(invoice.supplierConfirmedTotalAmount != null ? invoice.supplierConfirmedTotalAmount : livePreview.supTotalAmount).toLocaleString("en-IN")}
            </p>
          </div>

          <div className="border-t border-slate-200 pt-2">
            <p className="font-semibold text-blue-950">Final Buyer Invoice Summary (Buildohub → Buyer)</p>
            <div className="mt-1 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
              <div>Buyer Items Subtotal (incl. markup): ₹{livePreview.buyerLinesTaxable.toLocaleString("en-IN")}</div>
              {livePreview.freight > 0 ? <div>Buyer Freight (excl. GST): ₹{livePreview.freight.toLocaleString("en-IN")}</div> : null}
              {livePreview.other > 0 ? <div>Buyer Loading / Other (excl. GST): ₹{livePreview.other.toLocaleString("en-IN")}</div> : null}
              {livePreview.discount > 0 ? <div>Buyer Discount: -₹{livePreview.discount.toLocaleString("en-IN")}</div> : null}
              <div className="font-medium text-slate-900">
                Buyer Taxable Value: ₹
                {(invoice.buyerInvoice && invoice.buyerInvoice.status !== "CANCELLED"
                  ? invoice.buyerInvoice.taxableValue
                  : livePreview.buyerTaxableValue
                ).toLocaleString("en-IN")}
              </div>
              <div className="font-medium text-slate-900">
                Buyer Total GST: ₹
                {(invoice.buyerInvoice && invoice.buyerInvoice.status !== "CANCELLED"
                  ? invoice.buyerInvoice.taxAmount
                  : livePreview.buyerTotalTax
                ).toLocaleString("en-IN")}
              </div>
              {(() => {
                const roundingVal =
                  invoice.buyerInvoice && invoice.buyerInvoice.status !== "CANCELLED"
                    ? invoice.buyerInvoice.roundingAdjustment
                    : livePreview.buyerRoundingAmount;
                return roundingVal !== 0 ? (
                  <div>
                    Invoice Rounding: {roundingVal > 0 ? "+" : "-"}₹{Math.abs(roundingVal).toLocaleString("en-IN")}
                  </div>
                ) : null;
              })()}
            </div>
            <p className="mt-1.5 text-sm font-bold text-blue-950">
              {invoice.buyerInvoice && invoice.buyerInvoice.status !== "CANCELLED"
                ? `Final Invoiced Amount to Buyer (${invoice.buyerInvoice.invoiceNumber}): `
                : "Estimated Final Invoiced Amount to Buyer: "}
              ₹
              {(invoice.buyerInvoice && invoice.buyerInvoice.status !== "CANCELLED"
                ? invoice.buyerInvoice.totalAmount
                : livePreview.buyerFinalInvoiceTotal
              ).toLocaleString("en-IN")}
            </p>
          </div>
        </div>

        {!readOnly ? (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              disabled={saving}
              onClick={() => void saveReview()}
              className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-bold text-white disabled:opacity-50"
            >
              {saving ? "…" : "Save Review"}
            </button>
            <button
              disabled={saving || invoice.lineItems.length === 0 || !allUnitsConfirmed}
              onClick={() => void confirmInvoice()}
              title={!allUnitsConfirmed ? "Confirm the unit of measure for every line before confirming" : undefined}
              className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-50"
            >
              {saving ? "…" : "Confirm Invoice"}
            </button>
            <button
              disabled={saving}
              onClick={() => setShowRejectForm((v) => !v)}
              className="rounded-lg bg-red-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-50"
            >
              Reject Invoice
            </button>
          </div>
        ) : null}

        {showRejectForm ? (
          <div className="mt-3 space-y-2">
            <textarea
              value={rejectionReason}
              onChange={(e) => setRejectionReason(e.target.value)}
              placeholder="Enter rejection reason"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              rows={2}
            />
            <button
              disabled={saving}
              onClick={() => void rejectInvoice()}
              className="rounded-lg bg-red-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-50"
            >
              {saving ? "…" : "Confirm Rejection"}
            </button>
          </div>
        ) : null}
      </section>

      {invoice.status === "CONFIRMED" ? <SupplierPaymentPanel supplierInvoiceId={invoice.id} /> : null}
    </div>
  );
}


