"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { RatingStarsInput } from "./RatingStarsInput";

export type ConsolidatedVendorRating = {
  avgDeliveryRating: number | null;
  avgQualityRating: number | null;
  avgServiceConvenienceRating: number | null;
  overallRating: number | null;
  totalRatings: number;
  insufficientData: boolean;
};

export type VendorBuyerRatingItem = {
  id: string;
  orderId: string;
  deliveryRating: number;
  qualityRating: number;
  comment: string | null;
  hasReceipt?: boolean;
  createdAt: string;
  builder: {
    id: string;
    name: string | null;
    legalName: string | null;
    email: string | null;
  } | null;
  order: {
    id: string;
    enquiryId: string;
    orderNumber: string | null;
  } | null;
};

export type VendorAdminReviewItem = {
  id: string;
  orderId: string | null;
  deliveryServiceRating: number;
  productQualityRating: number;
  serviceConvenienceRating: number;
  overallScore: number;
  tags: string[];
  comment: string | null;
  createdAt: string;
  adminUser: {
    id: string;
    name: string | null;
    email: string | null;
  } | null;
  order: {
    id: string;
    enquiryId: string;
    orderNumber: string | null;
  } | null;
};

export type VendorOrderOption = {
  id: string;
  enquiryId: string;
  orderNumber: string | null;
  status: string;
  createdAt: string;
};

type Props = {
  vendorId: string;
  hasSupplierProfile: boolean;
  consolidatedRating: ConsolidatedVendorRating | null;
  buyerRatings: VendorBuyerRatingItem[];
  adminReviews: VendorAdminReviewItem[];
  recentOrders: VendorOrderOption[];
};

const SUPPLIER_REVIEW_TAGS = [
  "On-time delivery",
  "Consistent quality",
  "Responsive dispatch",
  "Accurate billing",
  "Flexible coordination",
  "Delayed dispatch",
  "Quality variance",
];

function formatRating(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  return value.toFixed(1);
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
  } catch {
    return iso;
  }
}

export function AdminVendorReviewPanel({
  vendorId,
  hasSupplierProfile,
  consolidatedRating,
  buyerRatings,
  adminReviews,
  recentOrders,
}: Props) {
  const router = useRouter();
  const [deliveryServiceRating, setDeliveryServiceRating] = useState(5);
  const [productQualityRating, setProductQualityRating] = useState(5);
  const [serviceConvenienceRating, setServiceConvenienceRating] = useState(5);
  const [orderId, setOrderId] = useState("");
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [comment, setComment] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const buyerAvg =
    buyerRatings.length > 0
      ? buyerRatings.reduce((acc, r) => acc + (r.deliveryRating + r.qualityRating) / 2, 0) /
        buyerRatings.length
      : null;
  const adminAvg =
    adminReviews.length > 0
      ? adminReviews.reduce((acc, r) => acc + Number(r.overallScore), 0) / adminReviews.length
      : null;

  const timeline = [
    ...adminReviews.map((r) => ({
      key: `admin-${r.id}`,
      source: "ADMIN" as const,
      createdAt: r.createdAt,
      adminReview: r,
    })),
    ...buyerRatings.map((r) => ({
      key: `buyer-${r.id}`,
      source: "BUYER" as const,
      createdAt: r.createdAt,
      buyerRating: r,
    })),
  ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  function toggleTag(tag: string) {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!hasSupplierProfile) return;

    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);

    try {
      const res = await fetch(`/api/admin/vendors/${encodeURIComponent(vendorId)}/reviews`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deliveryServiceRating,
          productQualityRating,
          serviceConvenienceRating,
          orderId: orderId || undefined,
          tags: selectedTags.length > 0 ? selectedTags : undefined,
          comment: comment.trim() || undefined,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.message || `Failed to submit supplier review (${res.status})`);
      }

      setOrderId("");
      setSelectedTags([]);
      setComment("");
      setSuccessMessage("Admin supplier review saved and consolidated rating updated.");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to save supplier review");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-4">
      <section className="panel p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-lg font-bold text-slate-950">Consolidated Supplier Ratings</h4>
            <p className="text-xs text-slate-500">
              Combined view across buyer order ratings and internal admin operational reviews.
            </p>
          </div>
          {consolidatedRating?.insufficientData ? (
            <span className="rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-700">
              Early sample ({consolidatedRating.totalRatings} review
              {consolidatedRating.totalRatings === 1 ? "" : "s"})
            </span>
          ) : null}
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Overall Rating
            </p>
            <p className="mt-1 text-2xl font-extrabold text-slate-950">
              {consolidatedRating?.overallRating !== null && consolidatedRating?.overallRating !== undefined
                ? `★ ${formatRating(consolidatedRating.overallRating)}`
                : "Unrated"}
            </p>
            <p className="text-[11px] text-slate-500">
              {consolidatedRating?.totalRatings ?? 0} total rating
              {(consolidatedRating?.totalRatings ?? 0) === 1 ? "" : "s"}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-3">
            <p className="text-[11px] font-semibold text-slate-500">Delivery Service</p>
            <p className="mt-1 text-xl font-bold text-slate-900">
              {formatRating(consolidatedRating?.avgDeliveryRating)}
              <span className="text-xs font-normal text-slate-400"> / 5</span>
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-3">
            <p className="text-[11px] font-semibold text-slate-500">Product Quality</p>
            <p className="mt-1 text-xl font-bold text-slate-900">
              {formatRating(consolidatedRating?.avgQualityRating)}
              <span className="text-xs font-normal text-slate-400"> / 5</span>
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-3">
            <p className="text-[11px] font-semibold text-slate-500">Service Convenience</p>
            <p className="mt-1 text-xl font-bold text-slate-900">
              {formatRating(consolidatedRating?.avgServiceConvenienceRating)}
              <span className="text-xs font-normal text-slate-400"> / 5</span>
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-3">
            <p className="text-[11px] font-semibold text-slate-500">Buyer vs Admin</p>
            <p className="mt-1 text-xs font-semibold text-slate-800">
              Buyer: {formatRating(buyerAvg)} ({buyerRatings.length})
            </p>
            <p className="mt-0.5 text-xs font-semibold text-indigo-700">
              Admin: {formatRating(adminAvg)} ({adminReviews.length})
            </p>
          </div>
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-[1.15fr_1.35fr]">
        <section className="panel p-5">
          <h4 className="text-lg font-bold text-slate-950">Rate Supplier (Admin Review)</h4>
          <p className="mt-1 text-xs text-slate-500">
            Record ops evaluation on delivery execution, product quality, and overall service convenience.
          </p>

          {!hasSupplierProfile ? (
            <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
              This vendor does not have an initialized supplier profile yet. Reviews can be recorded once the supplier profile is created.
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="mt-4 space-y-4">
              {error ? (
                <div className="rounded-lg bg-red-50 p-3 text-xs font-semibold text-red-700">
                  {error}
                </div>
              ) : null}
              {successMessage ? (
                <div className="rounded-lg bg-emerald-50 p-3 text-xs font-semibold text-emerald-700">
                  {successMessage}
                </div>
              ) : null}

              <RatingStarsInput
                id="vendor-delivery-rating"
                label="Delivery Service"
                description="Punctuality, vehicle coordination, and unloading support"
                value={deliveryServiceRating}
                onChange={setDeliveryServiceRating}
                disabled={submitting}
              />

              <RatingStarsInput
                id="vendor-quality-rating"
                label="Product Quality"
                description="Material grade adherence, batch consistency, and packaging"
                value={productQualityRating}
                onChange={setProductQualityRating}
                disabled={submitting}
              />

              <RatingStarsInput
                id="vendor-convenience-rating"
                label="Overall Service Convenience"
                description="Responsiveness, documentation accuracy, and issue resolution"
                value={serviceConvenienceRating}
                onChange={setServiceConvenienceRating}
                disabled={submitting}
              />

              <div>
                <label htmlFor="vendor-review-order" className="block text-xs font-semibold text-slate-800">
                  Link to Order (Optional)
                </label>
                <select
                  id="vendor-review-order"
                  value={orderId}
                  onChange={(e) => setOrderId(e.target.value)}
                  disabled={submitting}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 focus:border-slate-500 focus:outline-none"
                >
                  <option value="">General supplier evaluation (no specific order)</option>
                  {recentOrders.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.orderNumber || o.enquiryId} · {o.status} ({formatDate(o.createdAt)})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <span className="block text-xs font-semibold text-slate-800">Tags</span>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {SUPPLIER_REVIEW_TAGS.map((tag) => {
                    const active = selectedTags.includes(tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        disabled={submitting}
                        onClick={() => toggleTag(tag)}
                        className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                          active
                            ? "border-slate-900 bg-slate-900 text-white"
                            : "border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300"
                        }`}
                      >
                        {tag}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label htmlFor="vendor-review-comment" className="block text-xs font-semibold text-slate-800">
                  Admin Notes / Comment
                </label>
                <textarea
                  id="vendor-review-comment"
                  rows={3}
                  maxLength={2000}
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  disabled={submitting}
                  placeholder="Observations on delivery execution, SKU conformance, paperwork, or responsiveness..."
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-800 focus:border-slate-500 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-lg bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {submitting ? "Saving Review..." : "Submit Admin Supplier Review"}
              </button>
            </form>
          )}
        </section>

        <section className="panel p-5">
          <div className="flex items-center justify-between">
            <h4 className="text-lg font-bold text-slate-950">Review Timeline</h4>
            <span className="text-xs font-semibold text-slate-500">
              {timeline.length} entr{timeline.length === 1 ? "y" : "ies"}
            </span>
          </div>

          {timeline.length === 0 ? (
            <p className="mt-4 rounded-lg border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500">
              No buyer or admin reviews recorded for this vendor yet.
            </p>
          ) : (
            <div className="mt-4 space-y-3">
              {timeline.map((item) => {
                if (item.source === "ADMIN") {
                  const r = item.adminReview;
                  return (
                    <article
                      key={item.key}
                      className="rounded-xl border border-indigo-100 bg-indigo-50/40 p-3.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-bold text-indigo-800">
                            Admin Review
                          </span>
                          <span className="text-xs font-bold text-slate-900">
                            ★ {Number(r.overallScore).toFixed(1)}
                          </span>
                          {r.order ? (
                            <span className="rounded bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 ring-1 ring-slate-200">
                              Order {r.order.orderNumber || r.order.enquiryId}
                            </span>
                          ) : null}
                        </div>
                        <span className="text-[11px] text-slate-500">{formatDate(r.createdAt)}</span>
                      </div>

                      <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-slate-700">
                        <span>Delivery: <strong>{r.deliveryServiceRating}/5</strong></span>
                        <span>Quality: <strong>{r.productQualityRating}/5</strong></span>
                        <span>Convenience: <strong>{r.serviceConvenienceRating}/5</strong></span>
                      </div>

                      {r.tags.length > 0 ? (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {r.tags.map((tag) => (
                            <span
                              key={tag}
                              className="rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-700 ring-1 ring-slate-200"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      ) : null}

                      {r.comment ? (
                        <p className="mt-2 text-xs text-slate-700">{r.comment}</p>
                      ) : null}

                      <p className="mt-2 text-[11px] text-slate-500">
                        Reviewed by {r.adminUser?.name || r.adminUser?.email || "Admin"}
                      </p>
                    </article>
                  );
                }

                const b = item.buyerRating;
                const avg = ((b.deliveryRating + b.qualityRating) / 2).toFixed(1);
                return (
                  <article
                    key={item.key}
                    className="rounded-xl border border-slate-200 bg-white p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700">
                          Buyer Rating
                        </span>
                        <span className="text-xs font-bold text-slate-900">★ {avg}</span>
                        {b.order ? (
                          <span className="rounded bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-600 ring-1 ring-slate-200">
                            Order {b.order.orderNumber || b.order.enquiryId}
                          </span>
                        ) : null}
                        {b.hasReceipt ? (
                          <span className="rounded bg-sky-50 px-2 py-0.5 text-[10px] font-semibold text-sky-700">
                            Receipt Attached
                          </span>
                        ) : null}
                      </div>
                      <span className="text-[11px] text-slate-500">{formatDate(b.createdAt)}</span>
                    </div>

                    <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-slate-700">
                      <span>Delivery: <strong>{b.deliveryRating}/5</strong></span>
                      <span>Quality: <strong>{b.qualityRating}/5</strong></span>
                    </div>

                    {b.comment ? <p className="mt-2 text-xs text-slate-700">{b.comment}</p> : null}

                    <p className="mt-2 text-[11px] text-slate-500">
                      Submitted by{" "}
                      {b.builder?.legalName || b.builder?.name || b.builder?.email || "Buyer"}
                    </p>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
