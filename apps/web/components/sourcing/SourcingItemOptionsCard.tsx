"use client";

import { useMemo, useState } from "react";
import { AlertTriangle, BadgeCheck, CheckCircle2, Package } from "lucide-react";

import { getSupplierDisplayName } from "@/lib/supplier-display";
import {
  describeLocality,
  formatDistanceLabel,
  formatFreightSummary,
  formatInr,
  needsFreightDisclosure,
  type ItemGroupView,
  type StoredRecommendationView,
} from "./types";

type Props = {
  group: ItemGroupView;
  itemIndex: number;
  totalItems: number;
  selectedId: string | null;
  onSelect: (itemKey: string, recommendationId: string) => void;
  disabled?: boolean;
};

export default function SourcingItemOptionsCard({
  group,
  itemIndex,
  totalItems,
  selectedId,
  onSelect,
  disabled = false,
}: Props) {
  const [brandFilter, setBrandFilter] = useState<string>("ALL");

  const brands = useMemo(() => {
    const counts = new Map<string, number>();
    for (const rec of group.recommendations) {
      const b = (rec.productBrand ?? "").trim() || "Unbranded";
      counts.set(b, (counts.get(b) ?? 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [group.recommendations]);

  const visibleRecs = useMemo(() => {
    if (brandFilter === "ALL") return group.recommendations;
    return group.recommendations.filter(
      (rec) => ((rec.productBrand ?? "").trim() || "Unbranded") === brandFilter
    );
  }, [group.recommendations, brandFilter]);

  const qtyLabel =
    group.requestedQuantity !== null && group.requestedUnit
      ? `${group.requestedQuantity.toLocaleString("en-IN", { maximumFractionDigits: 3 })} ${group.requestedUnit}`
      : null;

  return (
    <section className="panel overflow-hidden">
      <header className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-200 bg-slate-50/70 px-4 py-3">
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[color:var(--posh-primary)] text-[11px] font-bold text-[color:var(--posh-primary-fg)]">
            {totalItems > 1 ? itemIndex + 1 : <Package className="h-3.5 w-3.5" aria-hidden="true" />}
          </div>
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              {group.label}
              {qtyLabel ? (
                <span className="ml-2 text-xs font-medium text-slate-500">· {qtyLabel}</span>
              ) : null}
            </h3>
            <p className="text-xs text-slate-500">
              {group.convertedNote ? (
                <span className="mr-2 rounded bg-slate-200/70 px-1.5 py-0.5 font-medium text-slate-700">
                  {group.convertedNote}
                </span>
              ) : null}
              Showing {group.recommendations.length} option
              {group.recommendations.length === 1 ? "" : "s"}
              {brands.length > 1 ? ` across ${brands.length} brands` : ""} — select your preferred
              option below.
            </p>
          </div>
        </div>
        {selectedId ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
            Selected
          </span>
        ) : null}
      </header>

      {brands.length > 1 ? (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-100 px-4 py-2">
          <button
            type="button"
            onClick={() => setBrandFilter("ALL")}
            className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
              brandFilter === "ALL"
                ? "bg-[color:var(--posh-primary)] text-[color:var(--posh-primary-fg)]"
                : "border border-slate-200 bg-white text-slate-600 hover:border-[color:var(--posh-primary)]"
            }`}
          >
            All brands ({group.recommendations.length})
          </button>
          {brands.map(([brandName, count]) => (
            <button
              key={brandName}
              type="button"
              onClick={() => setBrandFilter(brandName)}
              className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                brandFilter === brandName
                  ? "bg-[color:var(--posh-primary)] text-[color:var(--posh-primary-fg)]"
                  : "border border-slate-200 bg-white text-slate-600 hover:border-[color:var(--posh-primary)]"
              }`}
            >
              {brandName} ({count})
            </button>
          ))}
        </div>
      ) : null}

      {group.recommendations.length === 0 ? (
        <div className="px-4 py-5 text-xs text-slate-500">
          No active supplier quotes are available for this item right now. Try adjusting the size or
          asking in the chat below.
        </div>
      ) : (
        <div className="divide-y divide-slate-100">
          {visibleRecs.map((row: StoredRecommendationView) => {
            const isSelected = row.id === selectedId;
            const isTop = row.rank === 1;
            const supplierLabel = getSupplierDisplayName(row.supplierName, row.supplierId, row.rank - 1);
            const hasPrice = row.estimatedLandedCost !== null;
            return (
              <div
                key={row.id}
                onClick={() => {
                  if (!disabled && hasPrice) onSelect(group.itemKey, row.id);
                }}
                role="button"
                tabIndex={disabled || !hasPrice ? -1 : 0}
                onKeyDown={(e) => {
                  if ((e.key === "Enter" || e.key === " ") && !disabled && hasPrice) {
                    e.preventDefault();
                    onSelect(group.itemKey, row.id);
                  }
                }}
                className={`flex flex-col gap-3 px-4 py-3 transition-colors sm:flex-row sm:items-center sm:justify-between ${
                  isSelected
                    ? "bg-[rgba(var(--posh-wash-rgb,15,23,42),0.05)] ring-1 ring-inset ring-[color:var(--posh-primary)]"
                    : hasPrice && !disabled
                      ? "cursor-pointer hover:bg-slate-50"
                      : "opacity-75"
                }`}
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {row.productBrand ? (
                      <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
                        {row.productBrand}
                      </span>
                    ) : null}
                    <span className="text-sm font-semibold text-slate-900">
                      {row.productName || group.label}
                    </span>
                    {row.productGrade ? (
                      <span className="text-[11px] text-slate-500">({row.productGrade})</span>
                    ) : null}
                    {isTop ? (
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                        Recommended
                      </span>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                    <span className="inline-flex items-center gap-1 font-medium text-slate-700">
                      {supplierLabel}
                      {row.verifiedBadge ? (
                        <BadgeCheck className="h-3.5 w-3.5 text-[color:var(--posh-fg)]" aria-label="Verified supplier" />
                      ) : null}
                    </span>
                    {row.supplierRegion ? <span>{row.supplierRegion}</span> : null}
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                        row.locality === "LOCAL"
                          ? "bg-[rgba(var(--posh-wash-rgb,15,23,42),0.1)] text-[color:var(--posh-fg)]"
                          : "bg-slate-100 text-slate-500"
                      }`}
                    >
                      {describeLocality(row.locality)}
                    </span>
                    <span>
                      Delivery:{" "}
                      {row.deliveryDays === null
                        ? "No verified data"
                        : `${row.deliveryDays} day${row.deliveryDays === 1 ? "" : "s"}`}
                    </span>
                    {formatDistanceLabel(row.distanceKm, row.distanceSource) ? (
                      <span>{formatDistanceLabel(row.distanceKm, row.distanceSource)}</span>
                    ) : null}
                    <span>
                      Reliability:{" "}
                      {row.reliabilityScore === null ? "Not rated" : `${Math.round(row.reliabilityScore)}%`}
                    </span>
                  </div>
                  {row.serviceCoverageReason && row.servesArea === null ? (
                    <div className="text-[10px] text-amber-600">{row.serviceCoverageReason}</div>
                  ) : null}
                </div>

                <div className="flex shrink-0 items-center justify-between gap-4 sm:justify-end">
                  <div className="text-left sm:text-right">
                    <div className="text-sm font-bold text-slate-900">
                      {formatInr(row.estimatedLandedCost)}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {row.unitMaterialPrice !== null
                        ? `${formatInr(row.unitMaterialPrice)}/${row.unit || "unit"}`
                        : "Pricing unavailable"}
                      {hasPrice && formatFreightSummary(row)
                        ? ` · ${formatFreightSummary(row)}`
                        : hasPrice && row.dataGaps.includes("freight")
                          ? " · excl. freight"
                          : ""}
                    </div>
                    {needsFreightDisclosure(row.locality) && row.dataGaps.includes("freight") ? (
                      <div className="mt-0.5 inline-flex items-center gap-1 text-[10px] text-amber-600">
                        <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                        Freight may apply
                      </div>
                    ) : null}
                  </div>

                  <button
                    type="button"
                    disabled={disabled || !hasPrice}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!disabled && hasPrice) onSelect(group.itemKey, row.id);
                    }}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                      isSelected
                        ? "border-[color:var(--posh-primary)] bg-[color:var(--posh-primary)] text-[color:var(--posh-primary-fg)]"
                        : "border-slate-300 bg-white text-slate-700 hover:border-[color:var(--posh-primary)] hover:text-[color:var(--posh-fg)]"
                    }`}
                    aria-pressed={isSelected}
                  >
                    {isSelected ? "Selected" : "Select"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

