import { NextResponse } from "next/server";
import { getOrCreateBuilder, resolveUserCtx } from "@/lib/builder-db";
import { loadBuyerLedgerForUser, parseBuyerLedgerFilters } from "@/lib/buyer-ledger-server";

export const dynamic = "force-dynamic";

// GET /api/builder/ledger?siteId=...&dateFrom=...&dateTo=...&paymentStatus=...&search=...&includeUnconfirmed=true
export async function GET(request: Request) {
  try {
    const ctx = await resolveUserCtx(request);
    const user = await getOrCreateBuilder(ctx.userId, ctx.email, ctx.name);
    const url = new URL(request.url);
    const filters = parseBuyerLedgerFilters(url);

    const ledger = await loadBuyerLedgerForUser(user.id, filters);
    return NextResponse.json(ledger);
  } catch (error) {
    if (error instanceof Error && error.message === "UNAUTHENTICATED") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("Buyer ledger GET error:", error);
    return NextResponse.json({ error: "Failed to load account ledger" }, { status: 500 });
  }
}

