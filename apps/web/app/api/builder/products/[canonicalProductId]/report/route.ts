import { NextResponse } from "next/server";
import { APPROVED_SUPPLIER_PRODUCT_WHERE } from "@matsrc/db";
import { prisma, getOrCreateBuilder, getUserCtx } from "@/lib/builder-db";
import type { HistoryPoint } from "@/lib/price-forecast";
import { getOrRefreshMarketInsight } from "@/lib/market-insight";
import { buildReportIntelligence } from "@/lib/report-intelligence";
import { computeReportLandedCost } from "@/lib/report-landed-cost";
import { computeMarketBenchmark, type MarketBenchmarkResult } from "@/lib/market-benchmark";
import {
  getCanonicalSkuMarketContext,
  getDistrictCode,
  loadPriceHistoryRows,
  resolveCanonicalSkuId,
  resolveDistrictId,
  resolveUnitConversionFactor,
} from "@/lib/sourcing/sourcing-intelligence-data";
import { loadFreightObservations } from "@/lib/sourcing/sourcing-data";
import { getMarketReferencePrice, resolveFreight } from "@/lib/sourcing/price-lookup";
import { getSupplierDisplayName } from "@/lib/supplier-display";

export const dynamic = "force-dynamic";

// Builder "price report" aggregated read endpoint (§1-§6 of the price-report
// feature). Builder-only, direct-Prisma, mirroring the existing
// price-comparison/[canonicalProductId] route pattern. Bundles everything
// the report page needs in one round trip:
//   - signal: Buy/Hold/Wait verdict
//   - history: raw PriceSnapshot rows (capped, newest first)
//   - forecast: transparent statistical projection + confidence band
//   - bestPrice: all active suppliers ranked by landed cost
//   - regional: this builder's region vs up to 2 other regions with data
//   - marketInsight: cached (never live-per-view) LLM market summary
//
// Does NOT touch the public listings read path (apps/supplier's
// /api/public/listings) — reads directly from Prisma exactly like
// price-comparison/[canonicalProductId]/route.ts.
export async function GET(request: Request, { params }: { params: { canonicalProductId: string } }) {
  try {
    const ctx = getUserCtx(request);
    const user = await getOrCreateBuilder(ctx.userId, ctx.email, ctx.name);

    const { canonicalProductId } = params;
    if (!canonicalProductId) {
      return NextResponse.json({ error: "canonicalProductId is required" }, { status: 400 });
    }

    const canonicalProduct = await prisma.canonicalProduct.findUnique({
      where: { id: canonicalProductId },
      select: { id: true, title: true, category: { select: { name: true } } },
    });
    if (!canonicalProduct) {
      return NextResponse.json({ error: "Canonical product not found" }, { status: 404 });
    }

    // Builder's own region — derived from their first active Site.state,
    // per the audit decision to reuse Site.state as the region key rather
    // than introduce a new Region model. Also grab the site's city, which is
    // what the canonical district-intelligence resolution keys on (mirrors
    // the district-pricing route's own convention).
    const builderSite = await prisma.site.findFirst({
      where: { builderId: user.id, status: "ACTIVE" },
      select: { state: true, city: true },
      orderBy: { createdAt: "asc" },
    });
    const builderRegion = builderSite?.state || null;

    const [offers, historyRows] = await Promise.all([
      prisma.product.findMany({
        where: {
          canonicalProductId,
          isActive: true,
          isOrderable: true,
          category: { isOrderable: true },
          ...APPROVED_SUPPLIER_PRODUCT_WHERE,
        },
        select: {
          id: true,
          name: true,
          brand: true,
          basePrice: true,
          unit: true,
          stock: true,
          maxServiceableQty: true,
          supplierId: true,
          supplier: { select: { companyName: true } },
          brandRef: { select: { name: true } },
          pricingTiers: {
            select: { minQty: true, maxQty: true, tierPrice: true },
            orderBy: { minQty: "asc" },
          },
        },
        orderBy: { basePrice: "asc" },
      }),
      // 365-day cap: enough for the "All" range toggle + a full year of
      // regional/forecast context without unbounded growth.
      prisma.priceSnapshot.findMany({
        where: { canonicalProductId },
        orderBy: { capturedAt: "desc" },
        take: 365,
        select: { id: true, price: true, source: true, unit: true, region: true, capturedAt: true, supplierId: true },
      }),
    ]);

    // ── Module 1 & 3: signal + forecast ──────────────────────────────
    // P1 (Matsrc Intelligence Integration): prefer the canonical
    // district/state price-intelligence series (same data the AI Sourcing
    // Assistant uses) over the platform's own sparse PriceSnapshot series,
    // via the shared buildReportIntelligence() adapter — never a duplicate
    // calculation. resolveCanonicalSkuId/resolveDistrictId/loadPriceHistoryRows
    // are the exact same functions lib/sourcing/pipeline.ts calls.
    const canonicalSkuId = await resolveCanonicalSkuId(canonicalProductId);
    const districtId = builderSite?.city ? await resolveDistrictId(builderSite.city) : null;
    const canonicalDailyRows = canonicalSkuId
      ? await loadPriceHistoryRows(canonicalSkuId, districtId, 120)
      : [];

    const historyPoints: HistoryPoint[] = historyRows.map((r) => ({ price: Number(r.price), capturedAt: r.capturedAt }));
    const hasSupplierPrice = offers.length > 0;
    const intelligence = buildReportIntelligence({
      canonicalDailyRows,
      snapshotHistory: historyPoints,
      hasSupplierPrice,
      hasLandedCost: hasSupplierPrice,
    });
    const { signal, forecast } = intelligence;

    // ── Module 4: best price finder (landed cost) ────────────────────
    // P1: uses the sourcing assistant's calculateLandedCost() (via the
    // computeReportLandedCost adapter) instead of the old flat-fee
    // estimateLandedCost(), so freight is disclosed as a genuine data gap
    // rather than a fabricated ₹250 delivery estimate whenever the platform
    // has no real freight observation for that product.
    const freightByProduct = await loadFreightObservations(offers.map((o) => o.id));
    const bestPrice = offers
      .map((offer, idx) => {
        const { freight } = resolveFreight(freightByProduct.get(offer.id) ?? [], builderRegion);
        const breakdown = computeReportLandedCost(Number(offer.basePrice), freight);
        return {
          productId: offer.id,
          supplierId: offer.supplierId,
          supplierName: getSupplierDisplayName(offer.supplier.companyName, offer.supplierId, idx),
          brand: offer.brandRef?.name ?? offer.brand ?? null,
          unit: offer.unit,
          basePrice: Number(offer.basePrice),
          stock: offer.stock,
          maxServiceableQty: offer.maxServiceableQty,
          landedCost: breakdown,
        };
      })
      .sort((a, b) => a.landedCost.landedCost - b.landedCost.landedCost);

    // ── Module 4b: market benchmark ("vs. market") ────────────────────
    // P2-A (Market Benchmark): reuses the existing, previously-unwired
    // getMarketReferencePrice() (PricingResolutionService's DISTRICT > STATE
    // > NATIONAL hierarchy via apps/api's public/pricing/resolve) — no
    // second pricing-intelligence engine. Only ever compares the report's
    // own MATERIAL-ONLY price (the cheapest active offer's basePrice) against
    // the resolved reference, never a landed cost — see computeMarketBenchmark's
    // mandatory rules. Unit compatibility is checked via a genuine
    // PricingUnitConversion lookup, never guessed.
    let marketBenchmark: MarketBenchmarkResult = { available: false, unavailableReason: "NO_REFERENCE_DATA" };
    const cheapestOffer = bestPrice[0] ?? null;
    if (canonicalSkuId && cheapestOffer) {
      const skuContext = await getCanonicalSkuMarketContext(canonicalSkuId);
      const districtCode = districtId ? await getDistrictCode(districtId) : null;
      if (skuContext && districtCode) {
        const reference = await getMarketReferencePrice(skuContext.code, districtCode);
        const unitsDiffer =
          reference?.unit && reference.unit.trim().toLowerCase() !== cheapestOffer.unit.trim().toLowerCase();
        const unitConversionFactor = unitsDiffer
          ? await resolveUnitConversionFactor(skuContext.materialCategoryId, cheapestOffer.unit)
          : null;
        marketBenchmark = computeMarketBenchmark({
          reportUnit: cheapestOffer.unit,
          comparisonPrice: cheapestOffer.basePrice,
          reference:
            reference && reference.unit && reference.geographyLevel
              ? {
                  price: reference.price,
                  unit: reference.unit,
                  geographyLevel: reference.geographyLevel,
                  district: reference.district,
                  state: reference.state,
                  asOf: reference.asOf ?? "",
                  isStale: reference.isStale ?? false,
                  fallbackUsed: reference.fallbackUsed,
                }
              : null,
          unitConversionFactorToReferenceUnit: unitConversionFactor,
        });
      }
    }

    // ── Module 5: regional price variation ───────────────────────────
    // Groups snapshot rows by region (free-text, e.g. Site.state); "not
    // enough data" whenever fewer than 2 regions have at least 1 snapshot.
    const regionMap = new Map<string, number[]>();
    for (const row of historyRows) {
      if (!row.region) continue;
      const arr = regionMap.get(row.region) ?? [];
      arr.push(Number(row.price));
      regionMap.set(row.region, arr);
    }
    const regionalAverages = Array.from(regionMap.entries()).map(([region, prices]) => ({
      region,
      averagePrice: prices.reduce((s, p) => s + p, 0) / prices.length,
      sampleSize: prices.length,
    }));
    const regional = {
      builderRegion,
      hasEnoughData: regionalAverages.length >= 2,
      regions: regionalAverages.sort((a, b) => b.sampleSize - a.sampleSize).slice(0, 4),
    };

    // ── Module 6: market intelligence (12h TTL cache; never live per view) ──
    const categoryName = canonicalProduct.category?.name || "Construction material";
    const insightRegion = builderRegion || "India";
    const marketInsight = await getOrRefreshMarketInsight(categoryName, insightRegion);

    return NextResponse.json({
      canonicalProductId,
      title: canonicalProduct.title,
      category: categoryName,
      signal,
      forecast,
      history: historyRows.map((snapshot) => ({
        id: snapshot.id,
        price: Number(snapshot.price),
        source: snapshot.source,
        unit: snapshot.unit,
        region: snapshot.region,
        recordedAt: snapshot.capturedAt,
        supplierId: snapshot.supplierId,
      })),
      bestPrice,
      regional,
      marketInsight,
      dataSource: intelligence.dataSource,
      intelligenceDataGaps: intelligence.dataGaps,
      marketBenchmark,
    });
  } catch (error) {
    if (error instanceof Error && error.message === "UNAUTHENTICATED") {
      return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });
    }
    console.error("Price report GET error:", error);
    return NextResponse.json({ error: "Failed to fetch price report" }, { status: 500 });
  }
}
