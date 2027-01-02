// Data-access layer for the sourcing tools.
//
// This is the ONLY sourcing module that touches Prisma. Everything above it
// (product-search, supplier-search, landed-cost, ranking) is pure, and the LLM
// only ever sees the output of those pure functions — so there is no path by
// which model output becomes a query (§3, §20).
//
// Reuses existing platform data rather than new sources:
//   - Product / PricingTier / SupplierProfile / SupplierRating via Prisma
//   - PricePoint.freight for real freight observations
//   - Brand + PricingDistrict master data to keep extraction grounded

import {
  APPROVED_SUPPLIER_PRODUCT_WHERE,
  computeConsolidatedSupplierRating,
  type GeoPoint,
  type ServiceAreaMode,
} from "@matsrc/db";
import { prisma } from "@/lib/builder-db";
import { getSupplierDisplayName } from "@/lib/supplier-display";

import { buildGeographyIndex, type GeographyIndex } from "./geography";
import type { SourcingMatchableListing } from "./product-search";
import type { SupplierListingRow } from "./supplier-search";
import type { FreightObservation } from "./price-lookup";

/** Master data used to keep requirement extraction grounded in reality. */
export type SourcingMasterData = {
  brands: string[];
  locations: string[];
};

/**
 * Loads real Brand names and real place names.
 *
 * Locations come from PricingDistrict (the platform's district master data, from
 * the pricing/AGNI module) plus the distinct SupplierProfile.region values that
 * actually exist. Both are real — the assistant never matches against an
 * invented gazetteer.
 */
export async function loadMasterData(): Promise<SourcingMasterData> {
  const [brands, districts, regions] = await Promise.all([
    prisma.brand.findMany({ where: { isActive: true }, select: { name: true } }),
    prisma.pricingDistrict.findMany({ select: { name: true }, take: 1000 }),
    prisma.supplierProfile.findMany({
      where: { region: { not: null } },
      select: { region: true },
      distinct: ["region"],
    }),
  ]);

  const locations = new Set<string>();
  for (const district of districts) {
    if (district.name) locations.add(district.name);
  }
  for (const supplier of regions) {
    if (supplier.region) locations.add(supplier.region);
  }

  return {
    brands: brands.map((brand) => brand.name).filter(Boolean),
    locations: Array.from(locations),
  };
}

/**
 * Loads the platform's real district -> state hierarchy (PricingDistrict /
 * PricingState — the same master-data tables the AGNI price-intelligence
 * layer uses), so `find_suppliers` can classify a supplier's free-text
 * region as STATE-applicable (e.g. "Tamilnadu" applies to a request for
 * "Erode") using real data rather than a fabricated mapping. Read-only,
 * cheap (bounded row counts), and never mutates PricingDistrict/PricingState.
 */
export async function loadGeographyIndex(): Promise<GeographyIndex> {
  const [districts, states] = await Promise.all([
    prisma.pricingDistrict.findMany({
      select: { name: true, state: { select: { name: true } } },
      take: 1000,
    }),
    prisma.pricingState.findMany({ select: { name: true, code: true }, take: 100 }),
  ]);

  return buildGeographyIndex(
    districts.map((district) => ({ name: district.name, stateName: district.state.name })),
    states
  );
}

/**
 * Mean consolidated supplier score (buyer delivery/quality + admin service reviews), 0-5.
 *
 * Suppliers with no ratings are simply absent from the map — the caller maps
 * that to null, never to a default score.
 */
export async function loadSupplierRatings(): Promise<Map<string, number>> {
  const [buyerRows, adminRows] = await Promise.all([
    prisma.supplierRating.findMany({
      select: { supplierId: true, deliveryRating: true, qualityRating: true },
    }),
    prisma.adminSupplierReview.findMany({
      select: {
        supplierId: true,
        deliveryServiceRating: true,
        productQualityRating: true,
        serviceConvenienceRating: true,
      },
    }),
  ]);

  const bySupplier = new Map<
    string,
    {
      buyerRatings: Array<{ deliveryRating: number; qualityRating: number }>;
      adminReviews: Array<{
        deliveryServiceRating: number;
        productQualityRating: number;
        serviceConvenienceRating: number;
      }>;
    }
  >();

  for (const row of buyerRows) {
    const entry = bySupplier.get(row.supplierId) ?? { buyerRatings: [], adminReviews: [] };
    entry.buyerRatings.push(row);
    bySupplier.set(row.supplierId, entry);
  }

  for (const row of adminRows) {
    const entry = bySupplier.get(row.supplierId) ?? { buyerRatings: [], adminReviews: [] };
    entry.adminReviews.push(row);
    bySupplier.set(row.supplierId, entry);
  }

  const ratings = new Map<string, number>();
  for (const [supplierId, entry] of bySupplier.entries()) {
    const consolidated = computeConsolidatedSupplierRating(entry);
    if (consolidated.overallRating !== null) {
      ratings.set(supplierId, consolidated.overallRating);
    }
  }

  return ratings;
}

/**
 * Loads active listings with everything the sourcing tools need, in both the
 * matcher shape and the supplier-search shape.
 *
 * Prisma is the source here (rather than the public listings feed) because the
 * sourcing tools need supplier region, tier pricing and stock together as typed
 * values — the public feed carries display-formatted strings.
 */
export async function loadSourcingListings(): Promise<{
  matchable: SourcingMatchableListing[];
  rows: SupplierListingRow[];
}> {
  const [products, ratings] = await Promise.all([
    prisma.product.findMany({
      where: {
        isActive: true,
        isOrderable: true,
        category: { isOrderable: true },
        ...APPROVED_SUPPLIER_PRODUCT_WHERE,
      },
      select: {
        id: true,
        name: true,
        unit: true,
        brand: true,
        grade: true,
        basePrice: true,
        stock: true,
        maxServiceableQty: true,
        isActive: true,
        canonicalProductId: true,
        updatedAt: true,
        category: { select: { name: true } },
        brandRef: { select: { name: true } },
        gradeRef: { select: { name: true } },
        unitRef: { select: { code: true } },
        pricingTiers: { select: { minQty: true, maxQty: true, tierPrice: true } },
        supplier: {
          select: {
            id: true,
            companyName: true,
            region: true,
            verifiedBadge: true,
            dispatchDistrictId: true,
            dispatchLat: true,
            dispatchLng: true,
            serviceAreaMode: true,
            serviceRadiusKm: true,
            defaultFreightPerKmPerMt: true,
            servesAllDistricts: true,
            dispatchDistrict: {
              select: { id: true, code: true, name: true, latitude: true, longitude: true },
            },
            serviceAreas: {
              where: { isActive: true },
              select: {
                districtId: true,
                freightPerKmPerMt: true,
                estimatedDeliveryDays: true,
                isActive: true,
                district: { select: { name: true } },
              },
            },
          },
        },
      },
      take: 2000,
    }),
    loadSupplierRatings(),
  ]);

  const matchable: SourcingMatchableListing[] = [];
  const rows: SupplierListingRow[] = [];

  for (const product of products) {
    const brand = product.brandRef?.name ?? product.brand ?? null;
    const grade = product.gradeRef?.name ?? product.grade ?? null;
    const unit = product.unitRef?.code ?? product.unit;
    const basePrice = Number(product.basePrice);

    matchable.push({
      id: product.id,
      name: product.name,
      category: product.category.name,
      brand: brand ?? undefined,
      grade: grade ?? "",
      active: product.isActive,
      unit,
      canonicalProductId: product.canonicalProductId,
      supplierId: product.supplier.id,
      updatedAt: product.updatedAt.toISOString(),
      basePriceRaw: Number.isFinite(basePrice) ? basePrice : undefined,
    });

    rows.push({
      productId: product.id,
      productName: product.name,
      supplierId: product.supplier.id,
      supplierName: getSupplierDisplayName(product.supplier.companyName, product.supplier.id),
      supplierRegion: product.supplier.region,
      dispatchDistrictId: product.supplier.dispatchDistrictId,
      dispatchDistrictCode: product.supplier.dispatchDistrict?.code ?? null,
      dispatchDistrictName: product.supplier.dispatchDistrict?.name ?? null,
      dispatchPoint:
        product.supplier.dispatchLat != null && product.supplier.dispatchLng != null
          ? { lat: product.supplier.dispatchLat, lng: product.supplier.dispatchLng }
          : product.supplier.dispatchDistrict?.latitude != null &&
            product.supplier.dispatchDistrict?.longitude != null
          ? {
              lat: Number(product.supplier.dispatchDistrict.latitude),
              lng: Number(product.supplier.dispatchDistrict.longitude),
            }
          : null,
      serviceAreaMode: (product.supplier.serviceAreaMode ?? null) as ServiceAreaMode | null,
      serviceRadiusKm: product.supplier.serviceRadiusKm ?? null,
      defaultFreightPerKmPerMt:
        product.supplier.defaultFreightPerKmPerMt != null
          ? Number(product.supplier.defaultFreightPerKmPerMt)
          : null,
      servesAllDistricts: Boolean(product.supplier.servesAllDistricts),
      serviceAreas: (product.supplier.serviceAreas ?? []).map((a) => ({
        districtId: a.districtId,
        districtName: a.district.name,
        freightPerKmPerMt: a.freightPerKmPerMt != null ? Number(a.freightPerKmPerMt) : null,
        estimatedDeliveryDays: a.estimatedDeliveryDays ?? null,
        isActive: a.isActive,
      })),
      verifiedBadge: product.supplier.verifiedBadge,
      isActive: product.isActive,
      unit,
      brand,
      grade,
      basePrice: Number.isFinite(basePrice) ? basePrice : null,
      stock: product.stock,
      maxServiceableQty: product.maxServiceableQty,
      pricingTiers: product.pricingTiers.map((tier) => ({
        minQty: tier.minQty,
        maxQty: tier.maxQty,
        tierPrice: Number(tier.tierPrice),
      })),
      historicalRating: ratings.get(product.supplier.id) ?? null,
      // No per-supplier lead-time model exists in this schema; only real
      // SupplierQuote lead times (loaded below) ever populate this.
      leadTimeDays: null,
    });
  }

  return { matchable, rows };
}

/**
 * Real observed lead times per supplier, derived from existing
 * SupplierQuote.leadTimeDays rows (the only lead-time data this schema holds).
 *
 * Uses the most recent quoted lead time per supplier. Suppliers who have never
 * quoted a lead time are absent — their delivery time stays null and the ranking
 * engine records a data gap, rather than assuming a delivery promise the
 * supplier never made.
 */
export async function loadSupplierLeadTimes(): Promise<Map<string, number>> {
  const quotes = await prisma.supplierQuote.findMany({
    where: { leadTimeDays: { not: null } },
    select: { supplierId: true, leadTimeDays: true, createdAt: true },
    orderBy: { createdAt: "desc" },
    take: 1000,
  });

  const leadTimes = new Map<string, number>();
  for (const quote of quotes) {
    if (quote.leadTimeDays === null) continue;
    // First occurrence wins because the query is ordered newest-first.
    if (!leadTimes.has(quote.supplierId)) {
      leadTimes.set(quote.supplierId, quote.leadTimeDays);
    }
  }

  return leadTimes;
}

/**
 * Real freight observations for a set of products, from PricePoint — the only
 * table in this schema that records freight against a product/lane.
 */
export async function loadFreightObservations(
  productIds: string[]
): Promise<Map<string, FreightObservation[]>> {
  if (productIds.length === 0) return new Map();

  const points = await prisma.pricePoint.findMany({
    where: { productId: { in: productIds } },
    select: { productId: true, sourceCity: true, freight: true, recordedAt: true },
    orderBy: { recordedAt: "desc" },
    take: 500,
  });

  const byProduct = new Map<string, FreightObservation[]>();
  for (const point of points) {
    const freight = Number(point.freight);
    if (!Number.isFinite(freight) || freight <= 0) continue; // 0 freight is "not recorded", not "free"
    const existing = byProduct.get(point.productId) ?? [];
    existing.push({
      sourceCity: point.sourceCity,
      freight,
      recordedAt: point.recordedAt,
    });
    byProduct.set(point.productId, existing);
  }

  return byProduct;
}

export type ResolvedDeliveryTarget = {
  districtId: string | null;
  districtCode: string | null;
  districtName: string | null;
  point: GeoPoint | null;
};

/**
 * Resolves the buyer's delivery district and coordinates from the free-text
 * requirement location (and optional Site row coordinates when available).
 */
export async function resolveDeliveryTarget(
  locationName: string | null,
  siteCoords?: GeoPoint | null
): Promise<ResolvedDeliveryTarget> {
  const cleaned = (locationName ?? "").trim();
  if (!cleaned) {
    return {
      districtId: null,
      districtCode: null,
      districtName: null,
      point: siteCoords ?? null,
    };
  }

  const allDistricts = await prisma.pricingDistrict
    .findMany({
      select: { id: true, code: true, name: true, latitude: true, longitude: true },
      take: 1000,
    })
    .catch(() => []);

  const tight = (v: string) => v.trim().toLowerCase().replace(/\s+/g, "");
  const targetTight = tight(cleaned);
  const targetLower = cleaned.toLowerCase();

  const match =
    allDistricts.find((d) => tight(d.name) === targetTight || tight(d.code) === targetTight) ??
    allDistricts.find(
      (d) =>
        targetLower.includes(d.name.toLowerCase()) ||
        d.name.toLowerCase().includes(targetLower)
    ) ??
    null;

  const districtPoint =
    match?.latitude != null && match?.longitude != null
      ? { lat: Number(match.latitude), lng: Number(match.longitude) }
      : null;

  return {
    districtId: match?.id ?? null,
    districtCode: match?.code ?? null,
    districtName: match?.name ?? cleaned,
    point: siteCoords ?? districtPoint,
  };
}
