"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { RatingStarsInput } from "./RatingStarsInput";
import { RevealPiiCard } from "./RevealPiiCard";

export type BuyerRiskTierValue = "PREFERRED" | "STANDARD" | "WATCHLIST" | "HIGH_RISK";

export type BuyerBehaviorSummaryData = {
  reviews: {
    count: number;
    avgPaymentPromptness: number | null;
    avgOrderCommitment: number | null;
    avgSiteCoordination: number | null;
    avgDocumentationCompliance: number | null;
    overallScore: number | null;
    latestRiskTier: BuyerRiskTierValue | null;
    latestRecommendedCreditDays: number | null;
    latestRecommendedTerms: string | null;
    latestTags: string[];
  };
  telemetry: {
    totalOrders: number;
    deliveredOrders: number;
    cancelledOrders: number;
    cancellationRate: number | null;
    totalInvoices: number;
    paidInvoices: number;
    pendingInvoices: number;
    totalBilledAmount: number;
    outstandingAmount: number;
    onTimePaymentRate: number | null;
    avgDaysToPay: number | null;
    disputesCount: number;
  };
};

export type BuyerProfileDetail = {
  id: string;
  name: string | null;
  legalName: string | null;
  tradeName: string | null;
  email: string | null;
  phone: string | null;
  kycStatus?: string | null;
  gstin: string | null;
  billingAddress: string | null;
  billingCity: string | null;
  billingState: string | null;
  billingPincode: string | null;
  paymentDueDays: number;
  piiMasked?: boolean;
  creditProfile?: {
    bankGuaranteeEnabled: boolean;
    bankGuaranteeStatus: string;
    creditLimit: number | null;
  } | null;
};

export type BuyerBehaviorReviewItem = {
  id: string;
  orderId: string | null;
  paymentPromptnessRating: number;
  orderCommitmentRating: number;
  siteCoordinationRating: number;
  documentationComplianceRating: number;
  overallScore: number;
  riskTier: BuyerRiskTierValue;
  recommendedCreditDays: number | null;
  recommendedTerms: string | null;
  tags: string[];
  notes: string | null;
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

export type BuyerOrderItem = {
  id: string;
  enquiryId: string;
  orderNumber: string | null;
  status: string;
  paymentStatus: string;
  totalAmount: number;
  createdAt: string;
};

const RISK_TIERS: Array<{ value: BuyerRiskTierValue; label: string }> = [
  { value: "PREFERRED", label: "Preferred" },
  { value: "STANDARD", label: "Standard" },
  { value: "WATCHLIST", label: "Watchlist" },
  { value: "HIGH_RISK", label: "High Risk" },
];

export const RISK_TIER_BADGE: Record<BuyerRiskTierValue, string> = {
  PREFERRED: "border border-emerald-200 bg-emerald-50 text-emerald-700",
  STANDARD: "border border-slate-200 bg-slate-100 text-slate-700",
  WATCHLIST: "border border-amber-200 bg-amber-50 text-amber-700",
  HIGH_RISK: "border border-red-200 bg-red-50 text-red-700",
};

const CONTRACTOR_TAGS = [
  "Prompt payer",
  "GST / E-waybill ready",
  "Smooth site unloading",
  "Repeat buyer",
  "Follow-up needed for payment",
  "Frequent order changes",
  "Advance terms recommended",
  "Dispute prone",
];

function formatScore(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  return value.toFixed(1);
}

function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  return `${Math.round(value)}%`;
}

function formatCurrency(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || Number.isNaN(amount)) return "₹0";
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(amount);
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

type Props = {
  buyer: BuyerProfileDetail;
  behaviorSummary: BuyerBehaviorSummaryData | null;
  reviews: BuyerBehaviorReviewItem[];
  recentOrders: BuyerOrderItem[];
};

export function BuyerBehaviorRepository({
  buyer,
  behaviorSummary,
  reviews,
  recentOrders,
}: Props) {
  const router = useRouter();
  const [paymentPromptnessRating, setPaymentPromptnessRating] = useState(4);
  const [orderCommitmentRating, setOrderCommitmentRating] = useState(4);
  const [siteCoordinationRating, setSiteCoordinationRating] = useState(4);
  const [documentationComplianceRating, setDocumentationComplianceRating] = useState(4);
  const [riskTier, setRiskTier] = useState<BuyerRiskTierValue>(
    behaviorSummary?.reviews.latestRiskTier ?? "STANDARD"
  );
  const [recommendedCreditDays, setRecommendedCreditDays] = useState<string>(
    behaviorSummary?.reviews.latestRecommendedCreditDays !== null &&
      behaviorSummary?.reviews.latestRecommendedCreditDays !== undefined
      ? String(behaviorSummary.reviews.latestRecommendedCreditDays)
      : ""
  );
  const [recommendedTerms, setRecommendedTerms] = useState<string>(
    behaviorSummary?.reviews.latestRecommendedTerms ?? ""
  );
  const [orderId, setOrderId] = useState("");
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const telemetry = behaviorSummary?.telemetry;
  const reviewStats = behaviorSummary?.reviews;

  function toggleTag(tag: string) {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);

    let parsedCreditDays: number | undefined;
    if (recommendedCreditDays.trim() !== "") {
      const val = parseInt(recommendedCreditDays.trim(), 10);
      if (Number.isNaN(val) || val < 0) {
        setError("Recommended credit days must be a valid non-negative integer.");
        setSubmitting(false);
        return;
      }
      parsedCreditDays = val;
    }

    try {
      const res = await fetch(`/api/admin/buyers/${encodeURIComponent(buyer.id)}/reviews`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          paymentPromptnessRating,
          orderCommitmentRating,
          siteCoordinationRating,
          documentationComplianceRating,
          riskTier,
          recommendedCreditDays: parsedCreditDays,
          recommendedTerms: recommendedTerms.trim() || undefined,
          orderId: orderId || undefined,
          tags: selectedTags.length > 0 ? selectedTags : undefined,
          notes: notes.trim() || undefined,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.message || `Failed to save contractor review (${res.status})`);
      }

      setOrderId("");
      setSelectedTags([]);
      setNotes("");
      setSuccessMessage("Contractor behavior review recorded in repository.");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to save buyer behavior review");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link href="/buyers" className="text-xs font-semibold text-slate-500 hover:text-slate-800">
            ← Back to Buyers
          </Link>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-extrabold text-slate-950">
              {buyer.legalName || buyer.name || "Unnamed Buyer"}
            </h1>
            {reviewStats?.latestRiskTier ? (
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${RISK_TIER_BADGE[reviewStats.latestRiskTier]}`}
              >
                {reviewStats.latestRiskTier}
              </span>
            ) : (
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600">
                UNRATED RISK
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-slate-600">
            {buyer.tradeName ? `${buyer.tradeName} · ` : ""}
            {buyer.gstin ? `GSTIN ${buyer.gstin} · ` : ""}
            {buyer.billingCity && buyer.billingState
              ? `${buyer.billingCity}, ${buyer.billingState} · `
              : ""}
            Default Terms: <strong>{buyer.paymentDueDays > 0 ? `Net ${buyer.paymentDueDays}d` : "Immediate"}</strong>
            {buyer.creditProfile?.creditLimit
              ? ` · Credit Limit: ${formatCurrency(buyer.creditProfile.creditLimit)}`
              : ""}
          </p>
        </div>
      </div>

      <RevealPiiCard
        targetType="buyer"
        targetId={buyer.id}
        initialMasked={Boolean(buyer.piiMasked)}
        title="Buyer Contact & Compliance PII"
        initialData={{
          email: buyer.email ?? null,
          phone: buyer.phone ?? null,
          gstin: buyer.gstin ?? null,
        }}
      />

      <section className="panel p-5">
        <h2 className="text-sm font-bold uppercase tracking-wide text-slate-700">
          Objective Order & Payment Telemetry
        </h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-3">
            <p className="text-[11px] font-semibold text-slate-500">Order Track Record</p>
            <p className="mt-1 text-xl font-bold text-slate-900">
              {telemetry?.deliveredOrders ?? 0} / {telemetry?.totalOrders ?? 0}
              <span className="ml-1 text-xs font-normal text-slate-500">delivered</span>
            </p>
            <p className="text-[11px] text-slate-500">
              Cancelled: {telemetry?.cancelledOrders ?? 0} ({formatPercent(telemetry?.cancellationRate)})
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-3">
            <p className="text-[11px] font-semibold text-slate-500">Payment Punctuality</p>
            <p className="mt-1 text-xl font-bold text-slate-900">
              {formatPercent(telemetry?.onTimePaymentRate)}
              <span className="ml-1 text-xs font-normal text-slate-500">on-time</span>
            </p>
            <p className="text-[11px] text-slate-500">
              Avg days to pay:{" "}
              {telemetry?.avgDaysToPay !== null && telemetry?.avgDaysToPay !== undefined
                ? `${telemetry.avgDaysToPay.toFixed(1)}d`
                : "—"}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-3">
            <p className="text-[11px] font-semibold text-slate-500">Billing & Outstanding</p>
            <p className="mt-1 text-xl font-bold text-slate-900">
              {formatCurrency(telemetry?.totalBilledAmount)}
            </p>
            <p className="text-[11px] text-slate-500">
              Outstanding: {formatCurrency(telemetry?.outstandingAmount)} ({telemetry?.pendingInvoices ?? 0} pending inv)
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-3">
            <p className="text-[11px] font-semibold text-slate-500">Disputes & Behavior Score</p>
            <p className="mt-1 text-xl font-bold text-slate-900">
              {reviewStats?.overallScore !== null && reviewStats?.overallScore !== undefined
                ? `★ ${formatScore(reviewStats.overallScore)}`
                : "Unrated"}
              <span className="ml-1 text-xs font-normal text-slate-500">
                ({reviewStats?.count ?? 0} reviews)
              </span>
            </p>
            <p className="text-[11px] text-slate-500">
              Disputes logged: <strong>{telemetry?.disputesCount ?? 0}</strong>
            </p>
          </div>
        </div>

        <div className="mt-3 grid gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs sm:grid-cols-4">
          <div>
            <span className="text-slate-500">Payment Promptness: </span>
            <strong className="text-slate-900">{formatScore(reviewStats?.avgPaymentPromptness)} / 5</strong>
          </div>
          <div>
            <span className="text-slate-500">Order Commitment: </span>
            <strong className="text-slate-900">{formatScore(reviewStats?.avgOrderCommitment)} / 5</strong>
          </div>
          <div>
            <span className="text-slate-500">Site Coordination: </span>
            <strong className="text-slate-900">{formatScore(reviewStats?.avgSiteCoordination)} / 5</strong>
          </div>
          <div>
            <span className="text-slate-500">Docs & Compliance: </span>
            <strong className="text-slate-900">{formatScore(reviewStats?.avgDocumentationCompliance)} / 5</strong>
          </div>
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-[1.15fr_1.35fr]">
        <section className="panel p-5">
          <h3 className="text-lg font-bold text-slate-950">Record Contractor Behavior Review</h3>
          <p className="mt-1 text-xs text-slate-500">
            Build an institutional record of payment promptness, order commitment, site readiness, and commercial terms.
          </p>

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
              id="buyer-payment-promptness"
              label="Payment Promptness"
              description="Adherence to due dates, UTR discipline, and advance settlement speed"
              value={paymentPromptnessRating}
              onChange={setPaymentPromptnessRating}
              disabled={submitting}
            />

            <RatingStarsInput
              id="buyer-order-commitment"
              label="Order Commitment"
              description="Low post-confirmation cancellations, scope stability, and offtake reliability"
              value={orderCommitmentRating}
              onChange={setOrderCommitmentRating}
              disabled={submitting}
            />

            <RatingStarsInput
              id="buyer-site-coordination"
              label="Site & Unloading Coordination"
              description="Site access readiness, vehicle turnaround time, and receiving sign-off"
              value={siteCoordinationRating}
              onChange={setSiteCoordinationRating}
              disabled={submitting}
            />

            <RatingStarsInput
              id="buyer-docs-compliance"
              label="Documentation & GST Compliance"
              description="PO clarity, GST/e-waybill coordination, and GRN acknowledgment"
              value={documentationComplianceRating}
              onChange={setDocumentationComplianceRating}
              disabled={submitting}
            />

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="buyer-risk-tier" className="block text-xs font-semibold text-slate-800">
                  Risk Tier
                </label>
                <select
                  id="buyer-risk-tier"
                  value={riskTier}
                  onChange={(e) => setRiskTier(e.target.value as BuyerRiskTierValue)}
                  disabled={submitting}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 focus:border-slate-500 focus:outline-none"
                >
                  {RISK_TIERS.map((tier) => (
                    <option key={tier.value} value={tier.value}>
                      {tier.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="buyer-recommended-days" className="block text-xs font-semibold text-slate-800">
                  Recommended Credit Days
                </label>
                <input
                  id="buyer-recommended-days"
                  type="number"
                  min={0}
                  value={recommendedCreditDays}
                  onChange={(e) => setRecommendedCreditDays(e.target.value)}
                  disabled={submitting}
                  placeholder="e.g. 15"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-800 focus:border-slate-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="buyer-recommended-terms" className="block text-xs font-semibold text-slate-800">
                  Recommended Terms
                </label>
                <input
                  id="buyer-recommended-terms"
                  type="text"
                  maxLength={100}
                  value={recommendedTerms}
                  onChange={(e) => setRecommendedTerms(e.target.value)}
                  disabled={submitting}
                  placeholder="e.g. 50% Advance / Net 15"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-800 focus:border-slate-500 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="buyer-review-order" className="block text-xs font-semibold text-slate-800">
                  Link to Order (Optional)
                </label>
                <select
                  id="buyer-review-order"
                  value={orderId}
                  onChange={(e) => setOrderId(e.target.value)}
                  disabled={submitting}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 focus:border-slate-500 focus:outline-none"
                >
                  <option value="">General account review</option>
                  {recentOrders.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.orderNumber || o.enquiryId} · {o.status} ({formatDate(o.createdAt)})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <span className="block text-xs font-semibold text-slate-800">Behavior Tags</span>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {CONTRACTOR_TAGS.map((tag) => {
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
              <label htmlFor="buyer-review-notes" className="block text-xs font-semibold text-slate-800">
                Repository Notes
              </label>
              <textarea
                id="buyer-review-notes"
                rows={3}
                maxLength={2000}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                disabled={submitting}
                placeholder="Key payment observations, escalation history, site contacts, or commercial guidance..."
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-800 focus:border-slate-500 focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-lg bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {submitting ? "Saving Behavior Review..." : "Save Behavior Review"}
            </button>
          </form>
        </section>

        <div className="space-y-4">
          <section className="panel p-5">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-slate-950">Contractor Review Log</h3>
              <span className="text-xs font-semibold text-slate-500">
                {reviews.length} review{reviews.length === 1 ? "" : "s"}
              </span>
            </div>

            {reviews.length === 0 ? (
              <p className="mt-4 rounded-lg border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500">
                No behavior reviews logged yet for this buyer.
              </p>
            ) : (
              <div className="mt-4 space-y-3">
                {reviews.map((review) => (
                  <article key={review.id} className="rounded-xl border border-slate-200 bg-white p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${RISK_TIER_BADGE[review.riskTier]}`}
                        >
                          {review.riskTier}
                        </span>
                        <span className="text-xs font-bold text-slate-900">
                          ★ {Number(review.overallScore).toFixed(1)} / 5
                        </span>
                        {review.order ? (
                          <span className="rounded bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-600 ring-1 ring-slate-200">
                            Order {review.order.orderNumber || review.order.enquiryId}
                          </span>
                        ) : null}
                      </div>
                      <span className="text-[11px] text-slate-500">{formatDate(review.createdAt)}</span>
                    </div>

                    <div className="mt-2 grid grid-cols-2 gap-1.5 text-[11px] text-slate-700 sm:grid-cols-4">
                      <span>Payment: <strong>{review.paymentPromptnessRating}/5</strong></span>
                      <span>Commitment: <strong>{review.orderCommitmentRating}/5</strong></span>
                      <span>Site: <strong>{review.siteCoordinationRating}/5</strong></span>
                      <span>Docs: <strong>{review.documentationComplianceRating}/5</strong></span>
                    </div>

                    {(review.recommendedCreditDays !== null || review.recommendedTerms) ? (
                      <p className="mt-2 text-[11px] font-medium text-indigo-700">
                        Recommended Terms:{" "}
                        {review.recommendedCreditDays !== null
                          ? `Net ${review.recommendedCreditDays}d`
                          : ""}
                        {review.recommendedCreditDays !== null && review.recommendedTerms ? " · " : ""}
                        {review.recommendedTerms || ""}
                      </p>
                    ) : null}

                    {review.tags.length > 0 ? (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {review.tags.map((tag) => (
                          <span
                            key={tag}
                            className="rounded-full bg-slate-50 px-2 py-0.5 text-[10px] font-semibold text-slate-700 ring-1 ring-slate-200"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    ) : null}

                    {review.notes ? <p className="mt-2 text-xs text-slate-700">{review.notes}</p> : null}

                    <p className="mt-2 text-[11px] text-slate-500">
                      Logged by {review.adminUser?.name || review.adminUser?.email || "Admin"}
                    </p>
                  </article>
                ))}
              </div>
            )}
          </section>

          <section className="panel p-5">
            <h3 className="text-lg font-bold text-slate-950">Recent Orders</h3>
            {recentOrders.length === 0 ? (
              <p className="mt-3 text-xs text-slate-500">No orders placed yet.</p>
            ) : (
              <div className="mt-3 overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-3 py-2 font-semibold">Order</th>
                      <th className="px-3 py-2 font-semibold">Status</th>
                      <th className="px-3 py-2 font-semibold">Payment</th>
                      <th className="px-3 py-2 text-right font-semibold">Amount</th>
                      <th className="px-3 py-2 text-right font-semibold">Date</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {recentOrders.slice(0, 10).map((o) => (
                      <tr key={o.id}>
                        <td className="px-3 py-2 font-semibold text-slate-800">
                          {o.orderNumber || o.enquiryId}
                        </td>
                        <td className="px-3 py-2 text-slate-600">{o.status}</td>
                        <td className="px-3 py-2 text-slate-600">{o.paymentStatus}</td>
                        <td className="px-3 py-2 text-right font-medium text-slate-800">
                          {formatCurrency(o.totalAmount)}
                        </td>
                        <td className="px-3 py-2 text-right text-slate-500">
                          {formatDate(o.createdAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
