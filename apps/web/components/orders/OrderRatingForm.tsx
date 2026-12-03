"use client";

import { useEffect, useRef, useState } from "react";
import { Upload, X } from "lucide-react";
import { builderApiGet, builderApiPost, builderApiUpload } from "@/lib/api";

type Props = {
  orderId: string;
};

const ALLOWED_RECEIPT_TYPES = ["image/jpeg", "image/jpg", "image/png", "application/pdf"];
const MAX_RECEIPT_SIZE_BYTES = 5 * 1024 * 1024;

type ReceiptUploadState = "idle" | "uploading" | "success" | "error";

type ReceiptMetadata = {
  exists: boolean;
  fileName: string | null;
};

type SubmittedRating = {
  id: string;
  orderId: string;
  deliveryRating: number;
  qualityRating: number;
  comment: string | null;
  createdAt: string;
  updatedAt: string;
  editableUntil: string;
  canEdit: boolean;
  receipt?: ReceiptMetadata;
};

type RatingResponse = {
  exists: boolean;
  rating: SubmittedRating | null;
};

type SaveRatingResponse = {
  id: string;
  orderId: string;
  updated: boolean;
  rating?: SubmittedRating;
};

function renderStars(count: number): string {
  const clamped = Math.max(0, Math.min(5, Math.round(count)));
  return "★".repeat(clamped) + "☆".repeat(5 - clamped);
}

function formatDateTime(value: string): string {
  return new Intl.DateTimeFormat("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

export default function OrderRatingForm({ orderId }: Props) {
  const [deliveryRating, setDeliveryRating] = useState(5);
  const [qualityRating, setQualityRating] = useState(5);
  const [comment, setComment] = useState("");
  const [submittedRating, setSubmittedRating] = useState<SubmittedRating | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [loading, setLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Receipt upload is entirely independent of rating-save success/failure —
  // selecting/uploading a file never blocks or reverts the rating itself.
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [receiptError, setReceiptError] = useState<string | null>(null);
  const [receiptState, setReceiptState] = useState<ReceiptUploadState>("idle");
  const [uploadedReceiptName, setUploadedReceiptName] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // A previously uploaded receipt (from an earlier visit/session) — fetched
  // alongside the existing rating so reload shows both the submitted rating
  // and any previously attached receipt link.
  const [existingReceipt, setExistingReceipt] = useState<ReceiptMetadata | null>(null);

  useEffect(() => {
    let cancelled = false;
    setInitialLoading(true);
    builderApiGet<RatingResponse>(`/orders/${orderId}/rating`)
      .then((data) => {
        if (cancelled) return;
        if (data.exists && data.rating) {
          setSubmittedRating(data.rating);
          setDeliveryRating(data.rating.deliveryRating);
          setQualityRating(data.rating.qualityRating);
          setComment(data.rating.comment ?? "");
          setExistingReceipt(data.rating.receipt ?? null);
          setIsEditing(false);
        } else {
          setSubmittedRating(null);
          setExistingReceipt(null);
        }
      })
      .catch(() => {
        // Not loaded/authorized yet — gracefully fall back to empty form.
        if (!cancelled) {
          setSubmittedRating(null);
          setExistingReceipt(null);
        }
      })
      .finally(() => {
        if (!cancelled) setInitialLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [orderId]);

  function validateAndSetReceipt(selected: File | null) {
    setReceiptError(null);
    setReceiptState("idle");
    if (!selected) {
      setReceiptFile(null);
      return;
    }
    if (!ALLOWED_RECEIPT_TYPES.includes(selected.type)) {
      setReceiptError("Only JPG, JPEG, PNG or PDF files are allowed");
      return;
    }
    if (selected.size > MAX_RECEIPT_SIZE_BYTES) {
      setReceiptError("File must be 5 MB or smaller");
      return;
    }
    setReceiptFile(selected);
  }

  function removeReceipt() {
    setReceiptFile(null);
    setReceiptError(null);
    setReceiptState("idle");
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  async function uploadReceipt() {
    if (!receiptFile) return;
    setReceiptState("uploading");
    setReceiptError(null);
    try {
      const formData = new FormData();
      formData.append("file", receiptFile);
      const result = await builderApiUpload<{ fileName: string }>(`/orders/${orderId}/rating/receipt`, formData);
      setUploadedReceiptName(result.fileName);
      setExistingReceipt({ exists: true, fileName: result.fileName });
      setReceiptFile(null);
      setReceiptState("success");
    } catch {
      // Rating save (if any) already succeeded independently — only the
      // receipt step failed. Preserve the selected file so the user can
      // retry without re-selecting it.
      setReceiptError("Unable to upload receipt right now. You can retry below.");
      setReceiptState("error");
    }
  }

  async function handleSubmit() {
    setLoading(true);
    setError(null);
    setStatusMessage(null);
    try {
      const savedRes = await builderApiPost<SaveRatingResponse>(`/orders/${orderId}/rating`, {
        deliveryRating,
        qualityRating,
        comment: comment.trim() || undefined,
      });

      const nextRating: SubmittedRating = savedRes.rating ?? {
        id: savedRes.id,
        orderId: savedRes.orderId,
        deliveryRating,
        qualityRating,
        comment: comment.trim() || null,
        createdAt: submittedRating?.createdAt ?? new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        editableUntil: submittedRating?.editableUntil ?? new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString(),
        canEdit: true,
        receipt: existingReceipt ?? undefined,
      };
      setSubmittedRating(nextRating);
      setIsEditing(false);
      setStatusMessage(savedRes.updated ? "Rating updated." : "Rating saved.");

      // Submit the rating first; only if that succeeds do we attempt the
      // optional receipt upload, and its outcome is shown independently —
      // never silently marked as uploaded before the server confirms it.
      if (receiptFile) {
        await uploadReceipt();
      }
    } catch {
      setError("Unable to save rating right now.");
    } finally {
      setLoading(false);
    }
  }

  function startEditing() {
    if (!submittedRating) return;
    setDeliveryRating(submittedRating.deliveryRating);
    setQualityRating(submittedRating.qualityRating);
    setComment(submittedRating.comment ?? "");
    setError(null);
    setStatusMessage(null);
    setIsEditing(true);
  }

  if (initialLoading) {
    return (
      <div className="panel p-5 space-y-2">
        <h2 className="text-lg font-semibold text-slate-800">Supplier rating</h2>
        <p className="text-sm text-slate-500">Loading your rating…</p>
      </div>
    );
  }

  if (submittedRating && !isEditing) {
    return (
      <div className="panel p-5 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-800">Your Submitted Rating</h2>
            <p className="text-xs text-slate-500">
              Submitted {formatDateTime(submittedRating.createdAt)}
              {submittedRating.updatedAt !== submittedRating.createdAt
                ? ` · Updated ${formatDateTime(submittedRating.updatedAt)}`
                : ""}
            </p>
          </div>
          {submittedRating.canEdit ? (
            <button
              type="button"
              onClick={startEditing}
              className="rounded-lg border border-slate-300 px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Edit rating
            </button>
          ) : (
            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600">
              Locked (72h closed)
            </span>
          )}
        </div>

        {statusMessage ? (
          <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
            {statusMessage}
          </p>
        ) : null}

        <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-sm">
          <div>
            <p className="text-xs font-medium text-slate-500">Delivery</p>
            <p className="mt-0.5 font-semibold text-amber-600">
              {renderStars(submittedRating.deliveryRating)}{" "}
              <span className="text-xs text-slate-700">({submittedRating.deliveryRating}/5)</span>
            </p>
          </div>
          <div>
            <p className="text-xs font-medium text-slate-500">Product quality</p>
            <p className="mt-0.5 font-semibold text-amber-600">
              {renderStars(submittedRating.qualityRating)}{" "}
              <span className="text-xs text-slate-700">({submittedRating.qualityRating}/5)</span>
            </p>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 p-3 text-sm">
          <p className="text-xs font-medium text-slate-500">Review comment</p>
          <p className="mt-1 text-slate-800 whitespace-pre-wrap">
            {submittedRating.comment || "No comment added."}
          </p>
        </div>

        {existingReceipt?.exists ? (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm">
            <span className="truncate text-emerald-800">{existingReceipt.fileName}</span>
            <a
              href={`/api/builder/orders/${orderId}/rating/receipt/download`}
              target="_blank"
              rel="noreferrer"
              className="shrink-0 rounded-md border border-emerald-300 px-2 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
            >
              View/Download Receipt
            </a>
          </div>
        ) : null}

        {receiptError ? <p className="text-xs text-red-600">{receiptError}</p> : null}
        {receiptState === "error" && receiptFile ? (
          <button
            type="button"
            onClick={() => void uploadReceipt()}
            className="text-xs font-semibold text-[color:var(--posh-primary)] underline"
          >
            Retry receipt upload
          </button>
        ) : null}

        {submittedRating.canEdit ? (
          <p className="text-xs text-slate-500">
            Editable until {formatDateTime(submittedRating.editableUntil)}.
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="panel p-5 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-slate-800">
            {submittedRating ? "Edit your supplier rating" : "Rate supplier delivery and quality"}
          </h2>
          <p className="text-sm text-slate-500">
            Submit feedback for this delivered order. You can edit within 72 hours.
          </p>
        </div>
        {submittedRating && isEditing ? (
          <button
            type="button"
            disabled={loading}
            onClick={() => setIsEditing(false)}
            className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-50"
          >
            Cancel
          </button>
        ) : null}
      </div>

      <label className="block text-sm text-slate-700">
        Delivery rating
        <select
          value={deliveryRating}
          onChange={(event) => setDeliveryRating(Number(event.target.value))}
          className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2"
        >
          {[5, 4, 3, 2, 1].map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </label>

      <label className="block text-sm text-slate-700">
        Product quality rating
        <select
          value={qualityRating}
          onChange={(event) => setQualityRating(Number(event.target.value))}
          className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2"
        >
          {[5, 4, 3, 2, 1].map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </label>

      <label className="block text-sm text-slate-700">
        Comment (optional)
        <textarea
          value={comment}
          onChange={(event) => setComment(event.target.value)}
          rows={3}
          className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2"
          placeholder="How was delivery and product quality?"
        />
      </label>

      <div className="space-y-2">
        <p className="text-sm font-medium text-slate-700">Receipt copy (optional)</p>
        <p className="text-xs text-slate-500">Accepted formats: JPG, PNG or PDF. Max size 5 MB.</p>

        {existingReceipt?.exists && !receiptFile ? (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm">
            <span className="truncate text-emerald-800">{existingReceipt.fileName}</span>
            <a
              href={`/api/builder/orders/${orderId}/rating/receipt/download`}
              target="_blank"
              rel="noreferrer"
              className="shrink-0 rounded-md border border-emerald-300 px-2 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
            >
              View/Download
            </a>
          </div>
        ) : null}

        {!receiptFile ? (
          <label className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border border-dashed border-slate-300 px-4 py-6 text-center text-sm text-slate-500 hover:border-slate-400">
            <Upload className="h-5 w-5" />
            <span>Click to select a receipt (JPG, PNG or PDF, max 5 MB)</span>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/jpg,image/png,application/pdf"
              className="hidden"
              onChange={(event) => validateAndSetReceipt(event.target.files?.[0] ?? null)}
            />
          </label>
        ) : (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm">
            <span className="truncate text-slate-700">{receiptFile.name}</span>
            <button
              type="button"
              onClick={removeReceipt}
              aria-label="Remove selected receipt"
              disabled={receiptState === "uploading"}
              className="shrink-0 rounded-full p-1 text-slate-500 hover:text-slate-800 disabled:opacity-50"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {receiptError ? <p className="text-xs text-red-600">{receiptError}</p> : null}
        {receiptState === "uploading" ? <p className="text-xs text-slate-500">Uploading receipt…</p> : null}
        {receiptState === "success" && uploadedReceiptName ? (
          <p className="text-xs text-emerald-600">Receipt uploaded successfully.</p>
        ) : null}
        {receiptState === "error" ? (
          <button
            type="button"
            onClick={() => void uploadReceipt()}
            className="text-xs font-semibold text-[color:var(--posh-primary)] underline"
          >
            Retry receipt upload
          </button>
        ) : null}
      </div>

      <button
        type="button"
        onClick={() => void handleSubmit()}
        disabled={loading}
        className="posh-btn-solid w-full rounded-lg px-4 py-2 text-sm font-semibold disabled:opacity-60"
      >
        {loading ? "Saving..." : submittedRating ? "Update rating" : "Submit rating"}
      </button>
      {error ? <p className="text-xs text-red-600">{error}</p> : null}
    </div>
  );
}
