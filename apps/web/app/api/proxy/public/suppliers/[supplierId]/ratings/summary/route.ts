import { getConsolidatedSupplierRating } from "@matsrc/db";
import { prisma } from "@/lib/prisma";

// NOTE: These endpoints must always be served dynamically (no-store).
// This codebase previously shipped a production bug where a public listings
// route regressed to stale/cached rendering. Do not remove these headers.
const NO_STORE_CACHE_CONTROL = "no-store, no-cache, must-revalidate, proxy-revalidate";

export const dynamic = "force-dynamic";

/**
 * Direct-Prisma implementation of the consolidated supplier ratings summary endpoint.
 *
 * Aggregates both buyer `SupplierRating` and admin `AdminSupplierReview` rows
 * via `@matsrc/db`'s shared `getConsolidatedSupplierRating` helper, intentionally
 * overriding `/api/proxy/[...slug]` so it does not depend on the NestJS API proxy.
 */
export async function GET(_req: Request, { params }: { params: { supplierId: string } }) {
  const { supplierId } = params;

  try {
    const response = await getConsolidatedSupplierRating(prisma as any, supplierId);

    return Response.json(response, {
      headers: { "Cache-Control": NO_STORE_CACHE_CONTROL },
    });
  } catch (error) {
    console.error("Failed to fetch supplier ratings summary:", error);
    return Response.json(
      { error: "Failed to fetch supplier ratings summary" },
      { status: 500, headers: { "Cache-Control": NO_STORE_CACHE_CONTROL } }
    );
  }
}
