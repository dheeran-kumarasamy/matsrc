import type { SupplierRatingsSummaryData } from "@/lib/supplier-data";

function formatScore(value: number | null | undefined): string {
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

export function SupplierRatingsPanel({ data }: { data: SupplierRatingsSummaryData }) {
  const { consolidatedRating, recentFeedback } = data;

  return (
    <section className="panel p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-xl font-extrabold text-slate-900">Supplier Performance & Ratings</h3>
          <p className="mt-1 text-sm text-slate-600">
            Consolidated rating across verified buyer order deliveries and platform operations reviews.
          </p>
        </div>
        {consolidatedRating.insufficientData ? (
          <span className="rounded-full bg-amber-50 px-3 py-1 text-xs font-bold text-amber-700">
            Early rating ({consolidatedRating.totalRatings} review{consolidatedRating.totalRatings === 1 ? "" : "s"})
          </span>
        ) : (
          <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-bold text-emerald-700">
            Verified Rating ({consolidatedRating.totalRatings} reviews)
          </span>
        )}
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
          <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Overall Score</p>
          <p className="mt-1 text-2xl font-extrabold text-slate-900">
            {consolidatedRating.overallRating !== null
              ? `★ ${formatScore(consolidatedRating.overallRating)}`
              : "Unrated"}
          </p>
          <p className="text-xs text-slate-500">out of 5.0</p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <p className="text-xs font-semibold text-slate-500">Delivery Service</p>
          <p className="mt-1 text-xl font-bold text-slate-900">
            {formatScore(consolidatedRating.avgDeliveryRating)}
            <span className="text-xs font-normal text-slate-400"> / 5</span>
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <p className="text-xs font-semibold text-slate-500">Product Quality</p>
          <p className="mt-1 text-xl font-bold text-slate-900">
            {formatScore(consolidatedRating.avgQualityRating)}
            <span className="text-xs font-normal text-slate-400"> / 5</span>
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <p className="text-xs font-semibold text-slate-500">Service Convenience</p>
          <p className="mt-1 text-xl font-bold text-slate-900">
            {formatScore(consolidatedRating.avgServiceConvenienceRating)}
            <span className="text-xs font-normal text-slate-400"> / 5</span>
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <p className="text-xs font-semibold text-slate-500">Review Sources</p>
          <p className="mt-1 text-xs font-semibold text-slate-800">
            Buyers: {consolidatedRating.buyer.count} ({formatScore(consolidatedRating.buyer.overallRating)})
          </p>
          <p className="mt-0.5 text-xs font-semibold text-cyan-700">
            Operations: {consolidatedRating.admin.count} ({formatScore(consolidatedRating.admin.overallRating)})
          </p>
        </div>
      </div>

      {recentFeedback.length > 0 ? (
        <div className="mt-4 space-y-2">
          <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Recent Feedback</p>
          <div className="grid gap-2 md:grid-cols-2">
            {recentFeedback.map((item) => (
              <article key={item.id} className="rounded-xl border border-slate-200 bg-white p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                        item.source === "ADMIN"
                          ? "bg-cyan-50 text-cyan-800"
                          : "bg-emerald-50 text-emerald-700"
                      }`}
                    >
                      {item.source === "ADMIN" ? "Ops Review" : "Buyer Order"}
                    </span>
                    <span className="text-xs font-bold text-slate-900">
                      ★ {item.overallScore.toFixed(1)}
                    </span>
                  </div>
                  <span className="text-[11px] text-slate-500">{formatDate(item.createdAt)}</span>
                </div>

                <p className="mt-1.5 text-xs text-slate-700">
                  Delivery {item.deliveryRating}/5 · Quality {item.qualityRating}/5
                  {item.serviceConvenienceRating !== null
                    ? ` · Convenience ${item.serviceConvenienceRating}/5`
                    : ""}
                </p>

                {item.tags.length > 0 ? (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {item.tags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-700"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                ) : null}

                {item.comment ? (
                  <p className="mt-1.5 text-xs text-slate-600">{item.comment}</p>
                ) : null}
              </article>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}
