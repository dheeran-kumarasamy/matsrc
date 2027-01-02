// Distance resolution for AI Sourcing:
//   1. Check RouteDistanceCache (Postgres) for cached road distance.
//   2. On cache miss, call Google Distance Matrix API using server-only
//      GOOGLE_MAPS_SERVER_API_KEY (never NEXT_PUBLIC_*) and cache the result.
//   3. If no API key is configured or the API fails, fall back cleanly to
//      Haversine straight-line * 1.25 road-curvature estimate, explicitly tagged
//      "HAVERSINE_ESTIMATE" so the UI always discloses estimated distances.

import { estimateRoadDistanceKm, type DistanceSource, type GeoPoint } from "@matsrc/db";
import { prisma } from "@/lib/builder-db";

export type ResolvedDistance = {
  distanceKm: number | null;
  durationMinutes: number | null;
  source: DistanceSource;
};

function roundCoord(value: number): string {
  return value.toFixed(3);
}

export function buildGeoCacheKey(params: {
  districtCode?: string | null;
  point?: GeoPoint | null;
}): string | null {
  if (params.point && Number.isFinite(params.point.lat) && Number.isFinite(params.point.lng)) {
    return `geo:${roundCoord(params.point.lat)},${roundCoord(params.point.lng)}`;
  }
  if (params.districtCode) {
    return `dist:${params.districtCode.trim().toUpperCase()}`;
  }
  return null;
}

async function fetchGoogleRoadDistance(
  origin: GeoPoint,
  dest: GeoPoint
): Promise<{ roadDistanceKm: number; durationMinutes: number | null } | null> {
  const apiKey = process.env.GOOGLE_MAPS_SERVER_API_KEY?.trim();
  if (!apiKey) return null;

  try {
    const url = new URL("https://maps.googleapis.com/maps/api/distancematrix/json");
    url.searchParams.set("origins", `${origin.lat},${origin.lng}`);
    url.searchParams.set("destinations", `${dest.lat},${dest.lng}`);
    url.searchParams.set("mode", "driving");
    url.searchParams.set("units", "metric");
    url.searchParams.set("key", apiKey);

    const res = await fetch(url.toString(), {
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;

    const payload = (await res.json()) as {
      status?: string;
      rows?: Array<{
        elements?: Array<{
          status?: string;
          distance?: { value?: number };
          duration?: { value?: number };
        }>;
      }>;
    };

    const element = payload.rows?.[0]?.elements?.[0];
    if (payload.status !== "OK" || element?.status !== "OK") return null;
    const meters = element.distance?.value;
    if (typeof meters !== "number" || !Number.isFinite(meters) || meters < 0) return null;

    const seconds = element.duration?.value;
    return {
      roadDistanceKm: Math.round((meters / 1000) * 10) / 10,
      durationMinutes: typeof seconds === "number" ? Math.round(seconds / 60) : null,
    };
  } catch (err) {
    console.warn(
      "[sourcing] Google Distance Matrix lookup failed:",
      err instanceof Error ? err.message : "unknown error"
    );
    return null;
  }
}

export async function resolveRouteDistance(params: {
  originPoint: GeoPoint | null;
  originDistrictCode: string | null;
  destPoint: GeoPoint | null;
  destDistrictCode: string | null;
}): Promise<ResolvedDistance> {
  const { originPoint, originDistrictCode, destPoint, destDistrictCode } = params;

  // Same district with no pin coordinates -> 0 km local dispatch (or nominal small distance).
  if (
    originDistrictCode &&
    destDistrictCode &&
    originDistrictCode.toUpperCase() === destDistrictCode.toUpperCase() &&
    (!originPoint || !destPoint)
  ) {
    return { distanceKm: 0, durationMinutes: null, source: "HAVERSINE_ESTIMATE" };
  }

  const originKey = buildGeoCacheKey({ districtCode: originDistrictCode, point: originPoint });
  const destKey = buildGeoCacheKey({ districtCode: destDistrictCode, point: destPoint });

  if (!originKey || !destKey || !originPoint || !destPoint) {
    return { distanceKm: null, durationMinutes: null, source: "UNKNOWN" };
  }

  // 1. Check RouteDistanceCache first.
  const cached = await prisma.routeDistanceCache
    .findUnique({
      where: { originKey_destKey: { originKey, destKey } },
      select: { roadDistanceKm: true, durationMinutes: true, provider: true },
    })
    .catch(() => null);

  if (cached) {
    return {
      distanceKm: cached.roadDistanceKm,
      durationMinutes: cached.durationMinutes,
      source:
        cached.provider === "GOOGLE_ROUTES"
          ? "CACHED_GOOGLE_ROUTES"
          : cached.provider === "ADMIN_OVERRIDE"
          ? "ADMIN_OVERRIDE"
          : "HAVERSINE_ESTIMATE",
    };
  }

  // 2. Try Google Distance Matrix API (when GOOGLE_MAPS_SERVER_API_KEY is configured).
  const google = await fetchGoogleRoadDistance(originPoint, destPoint);
  if (google) {
    await prisma.routeDistanceCache
      .upsert({
        where: { originKey_destKey: { originKey, destKey } },
        update: {
          roadDistanceKm: google.roadDistanceKm,
          durationMinutes: google.durationMinutes,
          provider: "GOOGLE_ROUTES",
        },
        create: {
          originKey,
          destKey,
          roadDistanceKm: google.roadDistanceKm,
          durationMinutes: google.durationMinutes,
          provider: "GOOGLE_ROUTES",
        },
      })
      .catch(() => undefined);

    return {
      distanceKm: google.roadDistanceKm,
      durationMinutes: google.durationMinutes,
      source: "GOOGLE_ROUTES",
    };
  }

  // 3. Fallback: Haversine straight-line * 1.25 road-curvature estimate.
  const estimatedKm = estimateRoadDistanceKm(originPoint, destPoint);
  return {
    distanceKm: estimatedKm,
    durationMinutes: null,
    source: "HAVERSINE_ESTIMATE",
  };
}

