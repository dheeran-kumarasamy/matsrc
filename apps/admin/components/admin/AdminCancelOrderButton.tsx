"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export type AdminCancellationReasonOption = {
  readonly key: string;
  readonly label: string;
};

type AdminCancelOrderButtonProps = {
  orderId: string;
  orderRef: string;
  status: string;
  orderNumber?: string | null;
  paymentStatus?: string | null;
  poNumbers?: string[];
  activeInvoiceNumber?: string | null;
  reasons: readonly AdminCancellationReasonOption[];
};

export function AdminCancelOrderButton({
  orderId,
  orderRef,
  status,
  orderNumber,
  paymentStatus,
  poNumbers = [],
  activeInvoiceNumber,
  reasons,
}: AdminCancelOrderButtonProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<string | null>(null);
  const [otherDetail, setOtherDetail] = useState("");
  const [notes, setNotes] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (status === "CANCELLED") {
    return null;
  }

  const requiresOtherDetail = reason === "OTHER" && otherDetail.trim().length === 0;
  const typedCancelMatch = confirmText.trim().toUpperCase() === "CANCEL";
  const canSubmit = reason !== null && !requiresOtherDetail && acknowledged && typedCancelMatch && !submitting;

  const hasPo = poNumbers.length > 0;
  const isPostDispatch = status === "DISPATCHED" || status === "OUT_FOR_DELIVERY" || status === "DELIVERED";
  const isPaid = paymentStatus === "PAID";

  function resetDialog() {
    setReason(null);
    setOtherDetail("");
    setNotes("");
    setAcknowledged(false);
    setConfirmText("");
    setError(null);
  }

  async function handleConfirmCancel() {
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);

    try {
      const res = await fetch(`/api/admin/orders/${orderId}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reason,
          otherDetail: reason === "OTHER" ? otherDetail.trim() : undefined,
          notes: notes.trim() || undefined,
          acknowledged,
          confirmText: confirmText.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to cancel order.");
      }
      setOpen(false);
      resetDialog();
      router.refresh();
    } catch (err: any) {
      setError(err?.message || "An unexpected error occurred while cancelling.");
    } finally {
      setSubmitting(false);
    }
  }

  const displayTitle = orderNumber ? `${orderNumber} (#${orderRef})` : `#${orderRef}`;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="rounded-lg border border-rose-300 bg-rose-50 px-4 py-2 text-sm font-bold text-rose-700 transition hover:bg-rose-100"
      >
        Cancel Order
      </button>

      {open ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby={`admin-cancel-title-${orderId}`}
          onClick={() => {
            if (!submitting) {
              setOpen(false);
              resetDialog();
            }
          }}
        >
          <div
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="border-b border-slate-200 px-6 py-4">
              <p className="text-[11px] font-bold uppercase tracking-wider text-rose-600">
                Admin Override — Irreversible Action
              </p>
              <h2 id={`admin-cancel-title-${orderId}`} className="mt-1 text-lg font-extrabold text-slate-950">
                Cancel Order {displayTitle}?
              </h2>
            </div>

            <div className="space-y-4 p-6 text-sm">
              {/* Live order state / blast-radius summary */}
              <div className="rounded-xl border border-rose-200 bg-rose-50/80 p-3.5 text-xs text-rose-950">
                <p className="font-bold">Cancelling this order cannot be undone.</p>
                <ul className="mt-1.5 list-disc space-y-1 pl-4">
                  <li>
                    Current status: <span className="font-bold">{status}</span>
                    {paymentStatus ? ` · Payment: ${paymentStatus}` : ""}
                  </li>
                  {hasPo ? (
                    <li className="font-semibold text-rose-800">
                      Purchase Order already issued ({poNumbers.join(", ")}). Supplier fulfilment will be halted and notified.
                    </li>
                  ) : null}
                  {activeInvoiceNumber ? (
                    <li className="font-semibold text-rose-800">
                      Generated Buyer Invoice ({activeInvoiceNumber}) will be marked CANCELLED.
                    </li>
                  ) : null}
                  {isPostDispatch ? (
                    <li className="font-semibold text-rose-800">
                      Order is already {status}. Ensure offline logistics/return coordination with buyer and supplier.
                    </li>
                  ) : null}
                  {isPaid ? (
                    <li className="font-semibold text-amber-900">
                      Payment is marked PAID — handle any buyer refund or credit adjustment manually after cancellation.
                    </li>
                  ) : null}
                </ul>
              </div>

              {/* Required reason selection */}
              <div className="space-y-2">
                <label className="block text-sm font-bold text-slate-800">
                  Reason for cancellation <span className="text-rose-600">*</span>
                </label>
                <div className="flex flex-wrap gap-2">
                  {reasons.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => setReason(item.key)}
                      disabled={submitting}
                      className={`rounded-md border px-3 py-1.5 text-left text-xs font-semibold transition-colors disabled:opacity-60 ${
                        reason === item.key
                          ? "border-slate-900 bg-slate-900 text-white"
                          : "border-slate-300 text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                {reason === "OTHER" ? (
                  <input
                    type="text"
                    value={otherDetail}
                    onChange={(e) => setOtherDetail(e.target.value)}
                    maxLength={250}
                    disabled={submitting}
                    placeholder="Explain the cancellation reason (required)"
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                  />
                ) : null}
              </div>

              {/* Optional operational remarks */}
              <div className="space-y-1">
                <label htmlFor={`admin-cancel-notes-${orderId}`} className="block text-xs font-semibold text-slate-700">
                  Additional notes (optional, recorded in tracking & audit log)
                </label>
                <textarea
                  id={`admin-cancel-notes-${orderId}`}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  rows={2}
                  maxLength={400}
                  disabled={submitting}
                  placeholder="Ticket/call reference, refund note, or supplier coordination detail..."
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                />
              </div>

              {/* Explicit acknowledgment checkbox */}
              <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={acknowledged}
                  onChange={(e) => setAcknowledged(e.target.checked)}
                  disabled={submitting}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500"
                />
                <span>
                  I understand this will permanently cancel order <span className="font-semibold">{displayTitle}</span>,
                  notify the buyer and supplier, void any generated buyer invoice, and release any active advance
                  reservation.
                </span>
              </label>

              {/* Typed confirmation phrase */}
              <div className="space-y-1.5">
                <label htmlFor={`admin-confirm-cancel-${orderId}`} className="block text-sm font-bold text-slate-800">
                  Type <span className="font-mono font-extrabold text-rose-700">CANCEL</span> to confirm{" "}
                  <span className="text-rose-600">*</span>
                </label>
                <input
                  id={`admin-confirm-cancel-${orderId}`}
                  type="text"
                  value={confirmText}
                  onChange={(e) => setConfirmText(e.target.value)}
                  disabled={submitting}
                  autoComplete="off"
                  placeholder="Type CANCEL"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold uppercase tracking-wider focus:border-slate-900 focus:outline-none"
                />
              </div>

              {error ? <p className="text-xs font-semibold text-rose-600">{error}</p> : null}

              <div className="flex gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    resetDialog();
                  }}
                  disabled={submitting}
                  className="flex-1 rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                >
                  Keep Order
                </button>
                <button
                  type="button"
                  onClick={handleConfirmCancel}
                  disabled={!canSubmit}
                  className="flex-1 rounded-lg bg-rose-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {submitting ? "Cancelling..." : "Confirm Cancel Order"}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
