"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { builderApiPost } from "@/lib/api";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  CANCELLATION_REASONS,
  type CancellationReasonKey,
} from "@/lib/order-cancellation";

type CancelEnquiryButtonProps = {
  orderId: string;
  enquiryId: string;
  status: string;
  canCancel?: boolean;
  cancelBlockedReason?: string | null;
  onCancelled?: () => void;
};

export default function CancelEnquiryButton({
  orderId,
  enquiryId,
  status,
  canCancel = false,
  cancelBlockedReason = null,
  onCancelled,
}: CancelEnquiryButtonProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<CancellationReasonKey | null>(null);
  const [otherDetail, setOtherDetail] = useState("");
  const [confirmText, setConfirmText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (status === "CANCELLED" || status === "DELIVERED" || status === "DISPATCHED" || status === "OUT_FOR_DELIVERY") {
    return null;
  }

  if (!canCancel) {
    if (!cancelBlockedReason) return null;
    return (
      <div className="posh-card space-y-1.5 p-5">
        <h2 className="posh-card-title text-sm">Cancel enquiry</h2>
        <p className="posh-subtitle text-xs">{cancelBlockedReason}</p>
      </div>
    );
  }

  const requiresOtherDetail = reason === "OTHER" && otherDetail.trim().length === 0;
  const typedCancelMatch = confirmText.trim().toUpperCase() === "CANCEL";
  const canSubmit = reason !== null && !requiresOtherDetail && typedCancelMatch && !submitting;

  function resetDialogState() {
    setReason(null);
    setOtherDetail("");
    setConfirmText("");
    setError(null);
  }

  async function handleConfirmCancel() {
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      await builderApiPost<{ id: string; status: string }>(`/orders/${orderId}/cancel`, {
        reason,
        otherDetail: reason === "OTHER" ? otherDetail.trim() : undefined,
        confirmText: confirmText.trim(),
        requireReason: true,
      });
      setOpen(false);
      resetDialogState();
      onCancelled?.();
      router.refresh();
    } catch (err: any) {
      setError(err?.message || "Could not cancel this enquiry right now. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <div className="posh-card space-y-2.5 p-5">
        <h2 className="posh-card-title text-sm">No longer required?</h2>
        <p className="posh-subtitle text-xs">
          You can cancel enquiry #{enquiryId} and stop further processing at any time before a Purchase Order is
          created or payment is completed.
        </p>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="w-full rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-700 transition-colors hover:bg-rose-100"
        >
          Cancel Enquiry
        </button>
      </div>

      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          if (submitting) return;
          setOpen(nextOpen);
          if (!nextOpen) {
            resetDialogState();
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Cancel enquiry #{enquiryId}?</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 p-5">
            <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-3 text-xs text-rose-900">
              <p className="font-semibold">This action cannot be undone.</p>
              <p className="mt-1">
                {status === "PROCESSING"
                  ? "A supplier quotation has already been confirmed for this enquiry. Cancelling will notify the supplier and admin to stop fulfilment, reject open quotes, and release any reserved advance balance."
                  : "Cancelling will immediately close open supplier RFQs, reject pending quotations, and release any reserved advance balance."}
              </p>
            </div>

            <div className="space-y-2">
              <label className="block text-sm font-semibold text-slate-800">
                Reason for cancellation <span className="text-rose-600">*</span>
              </label>
              <div className="flex flex-wrap gap-2">
                {CANCELLATION_REASONS.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => setReason(item.key)}
                    disabled={submitting}
                    className={`rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60 ${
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
                  maxLength={200}
                  disabled={submitting}
                  placeholder="Enter reason details (required)"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                />
              ) : null}
            </div>

            <div className="space-y-1.5">
              <label htmlFor={`confirm-cancel-${orderId}`} className="block text-sm font-semibold text-slate-800">
                Type <span className="font-mono font-bold text-rose-700">CANCEL</span> to confirm{" "}
                <span className="text-rose-600">*</span>
              </label>
              <input
                id={`confirm-cancel-${orderId}`}
                type="text"
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                disabled={submitting}
                autoComplete="off"
                placeholder="Type CANCEL"
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold uppercase tracking-wider focus:border-slate-900 focus:outline-none"
              />
            </div>

            {error ? <p className="text-xs font-medium text-rose-600">{error}</p> : null}

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setOpen(false)}
                disabled={submitting}
                className="flex-1 rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
              >
                Keep Enquiry
              </button>
              <button
                type="button"
                onClick={handleConfirmCancel}
                disabled={!canSubmit}
                className="flex-1 rounded-md bg-rose-600 px-3 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting ? "Cancelling..." : "Confirm Cancellation"}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
