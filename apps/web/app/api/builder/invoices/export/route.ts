import { NextResponse } from "next/server";
import {
  createZipArchive,
  formatZipDownloadDateTag,
  MAX_BULK_INVOICE_ZIP_COUNT,
  parseFilterDateEnd,
  parseFilterDateStart,
  roundCurrency,
} from "@matsrc/db";
import { prisma, getOrCreateBuilder, resolveUserCtx } from "@/lib/builder-db";
import { serializeInvoice, invoiceInclude } from "@/lib/invoice-utils";
import { renderInvoicePdf } from "@/lib/invoice-pdf";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const VALID_PAYMENT_STATUSES = new Set(["PENDING", "PENDING_VERIFICATION", "PAID", "FAILED", "REFUNDED"]);

// GET /api/builder/invoices/export
//
// Downloads all generated Buildohub tax invoices belonging to the authenticated
// buyer as a single `.zip` archive of individual `INV-*.pdf` files (or returns a
// lightweight metadata preview when `?preview=1` is passed). Never discloses
// supplier identities (relies on `invoiceInclude`, which omits supplier).
export async function GET(request: Request) {
  try {
    const ctx = await resolveUserCtx(request);
    const user = await getOrCreateBuilder(ctx.userId, ctx.email, ctx.name);

    const url = new URL(request.url);
    const dateFromRaw = url.searchParams.get("dateFrom");
    const dateToRaw = url.searchParams.get("dateTo");
    const siteId = url.searchParams.get("siteId");
    const paymentStatusRaw = url.searchParams.get("paymentStatus")?.toUpperCase() ?? "ALL";
    const isPreview = url.searchParams.get("preview") === "1";

    const startDate = parseFilterDateStart(dateFromRaw);
    const endDate = parseFilterDateEnd(dateToRaw);
    if (startDate && endDate && startDate > endDate) {
      return NextResponse.json({ error: "Start date must be on or before end date." }, { status: 400 });
    }

    const where: any = {
      builderId: user.id,
      status: "GENERATED",
    };

    if (startDate || endDate) {
      where.invoiceDate = {};
      if (startDate) where.invoiceDate.gte = startDate;
      if (endDate) where.invoiceDate.lte = endDate;
    }

    if (siteId === "unassigned") {
      where.siteId = null;
    } else if (siteId && siteId !== "all") {
      where.siteId = siteId;
    }

    if (paymentStatusRaw !== "ALL" && VALID_PAYMENT_STATUSES.has(paymentStatusRaw)) {
      where.order = { paymentStatus: paymentStatusRaw };
    }

    if (isPreview) {
      const [rows, sites] = await Promise.all([
        prisma.invoice.findMany({
          where,
          orderBy: [{ invoiceDate: "desc" }, { createdAt: "desc" }],
          select: {
            id: true,
            invoiceNumber: true,
            invoiceDate: true,
            totalAmount: true,
            paymentStatus: true,
            enquiryId: true,
            site: { select: { name: true } },
            order: { select: { enquiryId: true, orderNumber: true, paymentStatus: true } },
          },
        }),
        prisma.site.findMany({
          where: { builderId: user.id },
          select: { id: true, name: true },
          orderBy: { name: "asc" },
        }),
      ]);

      const totalAmount = roundCurrency(rows.reduce((sum, row) => sum + Number(row.totalAmount), 0));

      return NextResponse.json({
        count: rows.length,
        totalAmount,
        maxLimit: MAX_BULK_INVOICE_ZIP_COUNT,
        sites,
        invoices: rows.slice(0, 50).map((row) => ({
          id: row.id,
          invoiceNumber: row.invoiceNumber,
          invoiceDate: row.invoiceDate,
          totalAmount: Number(row.totalAmount),
          paymentStatus: row.order?.paymentStatus ?? row.paymentStatus,
          orderRef: row.order?.orderNumber ?? row.order?.enquiryId ?? row.enquiryId ?? null,
          siteName: row.site?.name ?? "Unassigned",
        })),
      });
    }

    const invoiceRows = await prisma.invoice.findMany({
      where,
      orderBy: [{ invoiceDate: "desc" }, { createdAt: "desc" }],
      include: invoiceInclude,
      take: MAX_BULK_INVOICE_ZIP_COUNT + 1,
    });

    if (invoiceRows.length === 0) {
      return NextResponse.json(
        { error: "No generated invoices found for the selected date range and filters." },
        { status: 404 }
      );
    }

    if (invoiceRows.length > MAX_BULK_INVOICE_ZIP_COUNT) {
      return NextResponse.json(
        {
          error: `Found more than ${MAX_BULK_INVOICE_ZIP_COUNT} invoices. Please narrow your date range or site filter before downloading.`,
        },
        { status: 400 }
      );
    }

    const entries = await Promise.all(
      invoiceRows.map(async (row) => {
        const serialized = serializeInvoice(row);
        const pdfBuffer = await renderInvoicePdf(serialized);
        return {
          name: `${row.invoiceNumber}.pdf`,
          data: pdfBuffer,
        };
      })
    );

    const zipBuffer = createZipArchive(entries);
    const dateTag = formatZipDownloadDateTag(dateFromRaw, dateToRaw);
    const fileName = `buildohub-invoices-${dateTag}.zip`;

    return new NextResponse(zipBuffer as unknown as BodyInit, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${fileName}"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error: any) {
    if (error instanceof Error && error.message === "UNAUTHENTICATED") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("Builder bulk invoice export error:", error);
    return NextResponse.json({ error: "Failed to export buyer invoices." }, { status: 500 });
  }
}
