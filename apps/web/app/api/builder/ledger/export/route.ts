import { NextResponse } from "next/server";
import { getOrCreateBuilder, prisma, resolveUserCtx } from "@/lib/builder-db";
import { serializeBuyerLedgerCsv } from "@/lib/buyer-ledger";
import { renderBuyerLedgerPdf } from "@/lib/buyer-ledger-pdf";
import { loadBuyerLedgerForUser, parseBuyerLedgerFilters } from "@/lib/buyer-ledger-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GET /api/builder/ledger/export?format=csv|pdf&...
export async function GET(request: Request) {
  try {
    const ctx = await resolveUserCtx(request);
    const user = await getOrCreateBuilder(ctx.userId, ctx.email, ctx.name);
    const url = new URL(request.url);
    const format = (url.searchParams.get("format") ?? "csv").toLowerCase();
    const filters = parseBuyerLedgerFilters(url);

    const ledger = await loadBuyerLedgerForUser(user.id, filters);
    const dateSlug = new Date().toISOString().slice(0, 10);

    if (format === "pdf") {
      const ledgerMapping = await prisma.tallyLedgerMapping.findUnique({
        where: { builderId: user.id },
        select: { companyName: true },
      });

      const pdfBuffer = await renderBuyerLedgerPdf(ledger, {
        name: user.name || ctx.name || "Builder",
        companyName: ledgerMapping?.companyName ?? null,
        email: user.email,
      });

      return new Response(new Uint8Array(pdfBuffer), {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="buildohub-ledger-${dateSlug}.pdf"`,
          "Cache-Control": "no-store",
        },
      });
    }

    if (format !== "csv") {
      return NextResponse.json({ error: "Unsupported format. Use csv or pdf." }, { status: 400 });
    }

    const csv = serializeBuyerLedgerCsv(ledger);
    return new Response(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="buildohub-ledger-${dateSlug}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (error instanceof Error && error.message === "UNAUTHENTICATED") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("Buyer ledger export error:", error);
    return NextResponse.json({ error: "Failed to export account ledger" }, { status: 500 });
  }
}

