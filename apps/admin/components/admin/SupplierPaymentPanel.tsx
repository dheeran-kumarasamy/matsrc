"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { AdminApiError, adminApiGet, adminApiPost } from "@/lib/api-client";
import { formatCurrency } from "@/lib/currency";
import { StepUpModal } from "./StepUpModal";

type SupplierPayment = {
  id: string;
  amount: number;
  paymentDate: string;
  paymentMethod: string | null;
  paymentReference: string | null;
  remarks: string | null;
  recordedBy: string | null;
  createdAt: string;
};

type PaymentSummary = {
  supplierInvoiceId: string;
  invoiceStatus: "PENDING_REVIEW" | "REJECTED" | "CONFIRMED";
  confirmedTotalAmount: number | null;
  amountPaid: number;
  outstandingBalance: number | null;
  paymentStatus: "UNPAID" | "PARTIALLY_PAID" | "PAID" | null;
  payments: SupplierPayment[];
};

const PAYMENT_METHODS = ["BANK_TRANSFER", "UPI", "NET_BANKING", "CARD", "CREDIT", "COD"] as const;

const STATUS_STYLES: Record<string, string> = {
  UNPAID: "bg-rose-100 text-rose-700",
  PARTIALLY_PAID: "bg-amber-100 text-amber-700",
  PAID: "bg-emerald-100 text-emerald-700",
};

// Minimal Supplier Payment Tracking — a self-contained panel embedded into
// SupplierInvoiceReview.tsx, only once the invoice is CONFIRMED (payments
// are not eligible before then — see SupplierInvoicesService.recordPayment's
// server-side guard, the AUTHORITATIVE enforcement; this component simply
// hides the form earlier for a clean UX). Fetches its own data independently
// of the parent's existing review-form fetch, so adding this panel never
// alters the parent's existing state/props/network calls.
export function SupplierPaymentPanel({ supplierInvoiceId }: { supplierInvoiceId: string }) {
  const [summary, setSummary] = useState<PaymentSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [amount, setAmount] = useState("");
  const [paymentDate, setPaymentDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [paymentMethod, setPaymentMethod] = useState<string>("");
  const [paymentReference, setPaymentReference] = useState("");
  const [remarks, setRemarks] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fourEyesNotice, setFourEyesNotice] = useState<{ approvalId: string; thresholdInr?: number; message: string } | null>(null);
  const [approvedRequests, setApprovedRequests] = useState<Array<{ id: string; amountInr: number | string | null; payload: Record<string, unknown> }>>([]);
  const [stepUpOpen, setStepUpOpen] = useState(false);
  const [pendingApprovalRetry, setPendingApprovalRetry] = useState<string | undefined>(undefined);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [data, approvals] = await Promise.all([
        adminApiGet<PaymentSummary>(`/admin/supplier-invoices/${supplierInvoiceId}/payments`),
        adminApiGet<Array<{ id: string; action: string; entityType: string; entityId: string; amountInr: number | string | null; payload: Record<string, unknown> }>>(
          "/admin/approvals?status=APPROVED"
        ).catch(() => []),
      ]);
      setSummary(data);
      setApprovedRequests(
        approvals.filter(
          (a) => a.action === "SUPPLIER_PAYOUT" && a.entityType === "SupplierInvoice" && a.entityId === supplierInvoiceId
        )
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load payment summary");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supplierInvoiceId]);

  async function submitPayment(overrideApprovalId?: string, overridePayload?: Record<string, unknown>) {
    setFormError(null);
    const parsedAmount = overridePayload ? Number(overridePayload.amount ?? 0) : parseFloat(amount);
    const effectiveDate = typeof overridePayload?.paymentDate === "string" ? overridePayload.paymentDate : paymentDate;
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setFormError("Enter a valid payment amount greater than zero");
      return;
    }
    if (!effectiveDate) {
      setFormError("Enter a payment date");
      return;
    }

    setSubmitting(true);
    try {
      await adminApiPost(`/admin/supplier-invoices/${supplierInvoiceId}/payments`, {
        amount: parsedAmount,
        paymentDate: effectiveDate,
        paymentMethod: typeof overridePayload?.paymentMethod === "string" ? overridePayload.paymentMethod : paymentMethod || undefined,
        paymentReference: typeof overridePayload?.paymentReference === "string" ? overridePayload.paymentReference : paymentReference.trim() || undefined,
        remarks: typeof overridePayload?.remarks === "string" ? overridePayload.remarks : remarks.trim() || undefined,
        approvalId: overrideApprovalId || undefined,
      });
      setAmount("");
      setPaymentReference("");
      setRemarks("");
      setFourEyesNotice(null);
      setPendingApprovalRetry(undefined);
      // Refresh the balance/history from the server — never computed
      // client-side from the just-submitted form values, so the displayed
      // outstanding balance always reflects the authoritative server state
      // (including any concurrent payment recorded by another admin).
      await load();
    } catch (err) {
      if (err instanceof AdminApiError && err.code === "STEP_UP_REQUIRED") {
        setPendingApprovalRetry(overrideApprovalId);
        setStepUpOpen(true);
      } else if (err instanceof AdminApiError && err.code === "FOUR_EYES_APPROVAL_REQUIRED") {
        const approvalId = typeof err.data?.approvalId === "string" ? err.data.approvalId : "";
        const thresholdInr = typeof err.data?.thresholdInr === "number" ? err.data.thresholdInr : undefined;
        setFourEyesNotice({ approvalId, thresholdInr, message: err.message });
      } else {
        setFormError(err instanceof Error ? err.message : "Failed to record payment");
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return <p className="text-sm text-slate-500">Loading payment details…</p>;
  }

  if (error || !summary) {
    return <p className="text-sm font-semibold text-red-700">{error ?? "Payment summary unavailable"}</p>;
  }

  const remainingBalance = summary.outstandingBalance ?? 0;

  return (
    <section className="panel p-4">
      <h3 className="text-lg font-bold text-slate-950">Supplier Payment</h3>

      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div>
          <p className="text-xs font-semibold text-slate-500">Payable to Supplier</p>
          <p className="text-sm font-bold text-slate-900">
            {summary.confirmedTotalAmount !== null ? formatCurrency(summary.confirmedTotalAmount) : "—"}
          </p>
        </div>
        <div>
          <p className="text-xs font-semibold text-slate-500">Amount Paid</p>
          <p className="text-sm font-bold text-slate-900">{formatCurrency(summary.amountPaid)}</p>
        </div>
        <div>
          <p className="text-xs font-semibold text-slate-500">Outstanding Balance</p>
          <p className="text-sm font-bold text-slate-900">
            {summary.outstandingBalance !== null ? formatCurrency(summary.outstandingBalance) : "—"}
          </p>
        </div>
        <div>
          <p className="text-xs font-semibold text-slate-500">Status</p>
          {summary.paymentStatus ? (
            <span className={`inline-block rounded-full px-2 py-1 text-xs font-bold ${STATUS_STYLES[summary.paymentStatus]}`}>
              {summary.paymentStatus.replace("_", " ")}
            </span>
          ) : (
            <span className="text-sm text-slate-500">—</span>
          )}
        </div>
      </div>

      {formError ? <p className="mt-3 text-sm font-semibold text-red-700">{formError}</p> : null}

      {fourEyesNotice ? (
        <div className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
          <p className="font-bold">{fourEyesNotice.message}</p>
          <p className="mt-1">
            Approval Request ID: <span className="font-mono">{fourEyesNotice.approvalId || "created"}</span>. A second admin must approve it on{" "}
            <Link href="/approvals" className="font-bold underline">
              Four-Eyes Approvals →
            </Link>
          </p>
        </div>
      ) : null}

      {approvedRequests.length > 0 ? (
        <div className="mt-3 space-y-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
          <p className="font-bold">Approved Four-Eyes Payout Request Ready</p>
          {approvedRequests.map((req) => (
            <div key={req.id} className="flex flex-wrap items-center justify-between gap-2">
              <span>
                Request <span className="font-mono">{req.id}</span> ·{" "}
                {formatCurrency(Number(req.payload?.amount ?? req.amountInr ?? 0))}
              </span>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void submitPayment(req.id, req.payload)}
                className="rounded-lg bg-emerald-700 px-3 py-1 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50"
              >
                {submitting ? "…" : "Execute Approved Payout"}
              </button>
            </div>
          ))}
        </div>
      ) : null}

      {remainingBalance > 0.009 ? (
        <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
          <label className="text-xs font-semibold text-slate-600">
            Amount
            <input
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              type="number"
              min="0"
              step="0.01"
              placeholder={`Max ${formatCurrency(remainingBalance)}`}
              className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1 text-sm"
            />
          </label>
          <label className="text-xs font-semibold text-slate-600">
            Payment Date
            <input
              value={paymentDate}
              onChange={(e) => setPaymentDate(e.target.value)}
              type="date"
              className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1 text-sm"
            />
          </label>
          <label className="text-xs font-semibold text-slate-600">
            Payment Method
            <select
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1 text-sm"
            >
              <option value="">Not specified</option>
              {PAYMENT_METHODS.map((m) => (
                <option key={m} value={m}>
                  {m.replace("_", " ")}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs font-semibold text-slate-600">
            Reference / UTR
            <input
              value={paymentReference}
              onChange={(e) => setPaymentReference(e.target.value)}
              placeholder="Optional"
              className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1 text-sm"
            />
          </label>
          <label className="col-span-full text-xs font-semibold text-slate-600">
            Remarks
            <textarea
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              placeholder="Optional"
              rows={2}
              className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1 text-sm"
            />
          </label>
          <div className="col-span-full">
            <button
              disabled={submitting}
              onClick={() => void submitPayment()}
              className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-50"
            >
              {submitting ? "…" : "Record Payment"}
            </button>
          </div>
        </div>
      ) : (
        <p className="mt-3 text-sm font-semibold text-emerald-700">This invoice is fully paid.</p>
      )}

      <div className="mt-4">
        <h4 className="text-sm font-bold text-slate-900">Payment History</h4>
        {summary.payments.length === 0 ? (
          <p className="mt-1 text-sm text-slate-500">No payments recorded yet.</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {summary.payments.map((p) => (
              <li key={p.id} className="rounded-lg border border-slate-200 p-2 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-slate-900">{formatCurrency(p.amount)}</span>
                  <span className="text-xs text-slate-500">{new Date(p.paymentDate).toLocaleDateString("en-IN")}</span>
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  {p.paymentMethod ? p.paymentMethod.replace("_", " ") : "Method not specified"}
                  {p.paymentReference ? ` · Ref: ${p.paymentReference}` : ""}
                </p>
                {p.remarks ? <p className="mt-1 text-xs italic text-slate-500">{p.remarks}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </div>
      <StepUpModal
        open={stepUpOpen}
        title="Verify Identity to Record Supplier Payout"
        onClose={() => setStepUpOpen(false)}
        onSuccess={() => {
          setStepUpOpen(false);
          const matchingReq = pendingApprovalRetry
            ? approvedRequests.find((r) => r.id === pendingApprovalRetry)
            : undefined;
          void submitPayment(pendingApprovalRetry, matchingReq?.payload);
        }}
      />
    </section>
  );
}
