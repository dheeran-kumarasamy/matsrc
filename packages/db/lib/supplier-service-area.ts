// Shared pure helpers for supplier service areas, dispatch distance, and
// transport cost calculation (₹ / km / MT). Used by apps/supplier, apps/web
// (AI Sourcing), and apps/admin so every portal applies identical rules.

export type ServiceAreaMode = "STRICT_AREAS" | "RADIUS_AROUND_ORIGIN";

export type DistanceSource =
  | "GOOGLE_ROUTES"
  | "CACHED_GOOGLE_ROUTES"
  | "HAVERSINE_ESTIMATE"
  | "ADMIN_OVERRIDE"
  | "UNKNOWN";

export type FreightSource =
  | "SUPPLIER_DISTRICT_RATE"
  | "SUPPLIER_DEFAULT_RATE"
  | "PRICE_POINT_OBSERVATION"
  | "PLATFORM_FALLBACK_RATE"
  | "UNKNOWN";

export type GeoPoint = {
  lat: number;
  lng: number;
};

export type SupplierServiceCoverageInput = {
  serviceAreaMode: ServiceAreaMode | null;
  serviceRadiusKm: number | null;
  servesAllDistricts?: boolean;
  dispatchDistrictId?: string | null;
  dispatchDistrictName?: string | null;
  serviceAreas: Array<{
    districtId: string;
    districtName: string;
    freightPerKmPerMt?: number | null;
    estimatedDeliveryDays?: number | null;
    isActive?: boolean;
  }>;
  legacyRegion?: string | null;
};

export type ServiceCoverageEvaluation = {
  /**
   * true  = confirmed serves the target area
   * false = confirmed does NOT serve (eligible for exclusion)
   * null  = legacy supplier has not configured service areas/mode yet
   */
  servesArea: boolean | null;
  reason: string;
  matchedArea: {
    districtId: string;
    districtName: string;
    freightPerKmPerMt: number | null;
    estimatedDeliveryDays: number | null;
  } | null;
  /** True when only legacy free-text `region` was available. */
  usedLegacyRegion: boolean;
};

const DEFAULT_ROAD_CURVATURE_FACTOR = 1.25;

function norm(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

function tight(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase().replace(/\s+/g, "");
}

/**
 * Great-circle Haversine distance in kilometers between two coordinates.
 */
export function haversineDistanceKm(a: GeoPoint, b: GeoPoint): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371; // Earth mean radius in km
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h =
    sinDLat * sinDLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinDLng * sinDLng;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/**
 * Estimates road distance from straight-line coordinates using a conservative
 * curvature multiplier (default 1.25x). Always disclose as an estimate.
 */
export function estimateRoadDistanceKm(
  a: GeoPoint,
  b: GeoPoint,
  curvatureFactor = DEFAULT_ROAD_CURVATURE_FACTOR
): number {
  const km = haversineDistanceKm(a, b) * curvatureFactor;
  return Math.round(km * 10) / 10;
}

/**
 * Converts a consignment quantity into metric tonnes (MT) when the unit is
 * unambiguously weight-based. Returns null for non-weight units (BAG, NOS,
 * SQM, etc.) so transport cost is never guessed from an invented unit weight.
 */
export function convertQuantityToMt(
  quantity: number | null | undefined,
  unit: string | null | undefined
): number | null {
  if (typeof quantity !== "number" || !Number.isFinite(quantity) || quantity <= 0) {
    return null;
  }
  const u = (unit ?? "").trim().toUpperCase();
  if (["MT", "MTS", "TON", "TONS", "TONNE", "TONNES", "TNE"].includes(u)) {
    return quantity;
  }
  if (["KG", "KGS", "KILOGRAM", "KILOGRAMS"].includes(u)) {
    return quantity / 1000;
  }
  if (["QUINTAL", "QUINTALS", "QTL"].includes(u)) {
    return quantity / 10;
  }
  return null;
}

/**
 * Deterministic freight calculation for the confirmed `₹/km per MT` model:
 *   freight = ratePerKmPerMt * distanceKm * weightInMt
 */
export function calculateFreightPerKmPerMt(params: {
  ratePerKmPerMt: number | null | undefined;
  distanceKm: number | null | undefined;
  quantity: number | null | undefined;
  unit: string | null | undefined;
}): number | null {
  const { ratePerKmPerMt, distanceKm, quantity, unit } = params;
  if (
    typeof ratePerKmPerMt !== "number" ||
    !Number.isFinite(ratePerKmPerMt) ||
    ratePerKmPerMt <= 0
  ) {
    return null;
  }
  if (
    typeof distanceKm !== "number" ||
    !Number.isFinite(distanceKm) ||
    distanceKm < 0
  ) {
    return null;
  }
  const weightMt = convertQuantityToMt(quantity, unit);
  if (weightMt === null) {
    return null;
  }
  const total = ratePerKmPerMt * distanceKm * weightMt;
  return Math.round((total + Number.EPSILON) * 100) / 100;
}

/**
 * Parses a legacy comma-separated `SupplierProfile.region` string (e.g.
 * "Coimbatore, Tiruppur, Erode") into clean place tokens.
 */
export function parseLegacyRegionTokens(region: string | null | undefined): string[] {
  if (!region) return [];
  return Array.from(
    new Set(
      region
        .split(/[,;/|]+/)
        .map((part) => part.trim())
        .filter((part) => part.length > 0)
    )
  );
}

/**
 * Evaluates whether a supplier serves a target delivery district/location.
 *
 * Rules:
 * 1. `servesAllDistricts === true` -> serves every district.
 * 2. Active `SupplierServiceArea` matching target districtId or district name -> serves.
 * 3. `serviceAreaMode === "RADIUS_AROUND_ORIGIN"`:
 *    - If `distanceKm` is known and `serviceRadiusKm` > 0: serves iff `distanceKm <= serviceRadiusKm`.
 *    - If distance is unknown: cannot reject strictly -> returns `null` (disclosed as unknown).
 * 4. `serviceAreaMode === "STRICT_AREAS"`:
 *    - Strictly excludes any target not in active `serviceAreas` (or `dispatchDistrictId` when no areas listed? No — must be explicitly listed!).
 * 5. Legacy suppliers with NO `serviceAreaMode` and NO `serviceAreas`:
 *    - If `legacyRegion` is set, checks token overlap; returns `true` on match, else `null`
 *      (never hard-excludes unmigrated suppliers before they confirm strict areas vs radius).
 */
export function evaluateSupplierServiceCoverage(params: {
  supplier: SupplierServiceCoverageInput;
  targetDistrictId: string | null;
  targetLocation: string | null;
  distanceKm: number | null;
}): ServiceCoverageEvaluation {
  const { supplier, targetDistrictId, targetLocation, distanceKm } = params;
  const activeAreas = (supplier.serviceAreas ?? []).filter((a) => a.isActive !== false);
  const targetNorm = norm(targetLocation);
  const targetTight = tight(targetLocation);

  const matchedArea =
    activeAreas.find((area) => {
      if (targetDistrictId && area.districtId === targetDistrictId) return true;
      if (targetTight && tight(area.districtName) === targetTight) return true;
      if (targetNorm && (norm(area.districtName).includes(targetNorm) || targetNorm.includes(norm(area.districtName)))) {
        return true;
      }
      return false;
    }) ?? null;

  if (supplier.servesAllDistricts) {
    return {
      servesArea: true,
      reason: "Serves all districts",
      matchedArea: matchedArea
        ? {
            districtId: matchedArea.districtId,
            districtName: matchedArea.districtName,
            freightPerKmPerMt: matchedArea.freightPerKmPerMt ?? null,
            estimatedDeliveryDays: matchedArea.estimatedDeliveryDays ?? null,
          }
        : null,
      usedLegacyRegion: false,
    };
  }

  if (matchedArea) {
    return {
      servesArea: true,
      reason: `Explicitly serves ${matchedArea.districtName}`,
      matchedArea: {
        districtId: matchedArea.districtId,
        districtName: matchedArea.districtName,
        freightPerKmPerMt: matchedArea.freightPerKmPerMt ?? null,
        estimatedDeliveryDays: matchedArea.estimatedDeliveryDays ?? null,
      },
      usedLegacyRegion: false,
    };
  }

  if (supplier.serviceAreaMode === "RADIUS_AROUND_ORIGIN") {
    if (
      typeof supplier.serviceRadiusKm === "number" &&
      supplier.serviceRadiusKm > 0 &&
      typeof distanceKm === "number" &&
      Number.isFinite(distanceKm)
    ) {
      const within = distanceKm <= supplier.serviceRadiusKm;
      return {
        servesArea: within,
        reason: within
          ? `Within ${supplier.serviceRadiusKm} km service radius (${distanceKm} km away)`
          : `Outside ${supplier.serviceRadiusKm} km service radius (${distanceKm} km away)`,
        matchedArea: null,
        usedLegacyRegion: false,
      };
    }
    return {
      servesArea: null,
      reason: "Service radius configured, but distance to delivery site is unavailable",
      matchedArea: null,
      usedLegacyRegion: false,
    };
  }

  if (supplier.serviceAreaMode === "STRICT_AREAS" && activeAreas.length > 0) {
    const names = activeAreas.map((a) => a.districtName).join(", ");
    return {
      servesArea: false,
      reason: `Strictly serves only: ${names}`,
      matchedArea: null,
      usedLegacyRegion: false,
    };
  }

  // Legacy fallback for unmigrated suppliers who have not yet confirmed strict/radius mode.
  const tokens = parseLegacyRegionTokens(supplier.legacyRegion);
  if (tokens.length > 0 && targetNorm) {
    const matchedToken = tokens.find(
      (tok) => norm(tok) === targetNorm || norm(tok).includes(targetNorm) || targetNorm.includes(norm(tok))
    );
    if (matchedToken) {
      return {
        servesArea: true,
        reason: `Legacy region includes ${matchedToken} (pending confirmation)`,
        matchedArea: null,
        usedLegacyRegion: true,
      };
    }
  }

  return {
    servesArea: null,
    reason: "Supplier has not yet confirmed service areas / radius",
    matchedArea: null,
    usedLegacyRegion: tokens.length > 0,
  };
}

