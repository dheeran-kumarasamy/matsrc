import { NextResponse } from "next/server";
import { sortLineItemsByCartOrder } from "@matsrc/db";
import { auth } from "@/auth";
import { prisma } from "@matsrc/db";
import { ensureSupplierContext } from "@/lib/supplier-data";
import { renderRfqPdf, type RfqPdfData } from "@/lib/rfq-pdf";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GET /api/supplier/orders/[id]/rfq-pdf
//
// Download RFQ as PDF — Supplier Portal. Generated on demand from the
// authoritative, live Order/OrderItem/Product records (never a stored
// snapshot) — see the feature's Phase 1 investigation report.
//
// Authorization: possession of an order id alone is NOT sufficient — the
// order must have at least one OrderItem whose supplierId is the
// AUTHENTICATED supplier's own supplierProfile.id (mirrors
// getSupplierOrderDetail's / the supplier invoice download route's
// identical `where: { id, items: { some: { supplierId } } }` ownership
// scoping). An unrelated supplier changing the URL's order id simply gets
// no matching row (404), never another supplier's data — this correctly
// supports both the single-supplier and multi-supplier-candidate RFQ
// workflows without assuming every RFQ has exactly one supplier.
export async function GET(request: Request, { params }: { params: { id: string } }) {
  try {
    const session = await auth();
    const email = session?.user?.email;
    if (!email) {
      return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
    }

    const { supplierProfile } = await ensureSupplierContext(email);

    const supplierItemFilter = {
      OR: [
        { supplierId: supplierProfile.id },
        { candidates: { some: { supplierId: supplierProfile.id } } },
      ],
    };

    const order = await prisma.order.findFirst({
      where: {
        id: params.id,
        items: { some: supplierItemFilter },
      },
      select: {
        id: true,
        enquiryId: true,
        status: true,
        createdAt: true,
        deliveryAddress: true,
        deliveryDate: true,
        tentativeDeliveryDate: true,
        site: {
          select: { pincode: true },
        },
        // Only line items assigned to or inviting THIS supplier as a candidate
        // are rendered — competing suppliers' separate items are excluded.
        items: {
          where: supplierItemFilter,
          select: {
            quantity: true,
            sortOrder: true,
            product: {
              select: { name: true, description: true, unit: true, category: { select: { name: true } } },
            },
          },
        },
      },
    });

    if (!order || order.items.length === 0) {
      return NextResponse.json({ error: "RFQ not found" }, { status: 404 });
    }

    // Identity privacy: neither the builder's own identity nor the
    // supplier's own identity (or any competing supplier's) is ever
    // included — the requester is represented only by its Site name, and
    // the counterparty is always rendered as "BuildOhub" inside
    // renderRfqPdf itself (see rfq-pdf.ts's RfqPdfData doc comment). There
    // is deliberately no `builder`/`supplier` field on RfqPdfData to
    // populate here.
    const data: RfqPdfData = {
      rfqNumber: order.enquiryId ?? order.id,
      createdAt: order.createdAt,
      status: order.status,
      site: order.site,
      deliveryAddress: order.deliveryAddress,
      deliveryDate: order.deliveryDate ?? order.tentativeDeliveryDate,
      notes: null,
      lineItems: sortLineItemsByCartOrder(order.items, (item) => ({
        sortOrder: item.sortOrder ?? null,
        productName: item.product.name,
        category: item.product.category?.name ?? null,
      })).map((item) => ({
        productName: item.product.name,
        description: item.product.description,
        quantity: item.quantity,
        unit: item.product.unit,
      })),
    };

    const buffer = await renderRfqPdf(data);
    const filename = `RFQ-${data.rfqNumber}`.replace(/[\\/]/g, "-") + ".pdf";

    return new NextResponse(buffer as unknown as BodyInit, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (error) {
    console.error("Supplier RFQ PDF error:", error);
    return NextResponse.json({ error: "Failed to generate RFQ PDF" }, { status: 500 });
  }
}
