import { NextResponse } from "next/server";
import {
  calculateQuoteChargesGst,
  formatDispatchDateIn,
  PaymentStatus,
  roundCurrency,
  SupplierQuoteStatus,
} from "@matsrc/db";
import { prisma, getOrCreateBuilder, getUserCtx } from "@/lib/builder-db";
import { getSupplierDisplayName } from "@/lib/supplier-display";

export const dynamic = "force-dynamic";

function toTimestamp(value: Date | string | null | undefined): number {
  if (!value) return 0;
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

export async function GET(
  request: Request,
  { params }: { params: { id: string } }
) {
  try {
    const ctx = getUserCtx(request);
    const user = await getOrCreateBuilder(ctx.userId, ctx.email, ctx.name);

    const order = await prisma.order.findFirst({
      where: { id: params.id, userId: user.id },
      select: {
        id: true,
        enquiryId: true,
        status: true,
        paymentStatus: true,
        selectedSupplierId: true,
        selectedQuoteId: true,
        quoteSelectionCompletedAt: true,
        items: {
          select: { id: true },
        },
        purchaseOrders: {
          select: { id: true, poNumber: true, status: true },
          take: 1,
        },
        supplierQuotes: {
          where: { status: SupplierQuoteStatus.SENT_TO_BUYER },
          include: {
            supplier: { select: { id: true, companyName: true } },
            lineItem: {
              include: {
                product: { select: { id: true, name: true, unit: true } },
              },
            },
          },
          orderBy: { createdAt: "desc" },
        },
      },
    });

    if (!order) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }

    const isLocked = order.paymentStatus === PaymentStatus.PAID || order.purchaseOrders.length > 0;
    const lockReason = order.paymentStatus === PaymentStatus.PAID
      ? "Payment has already been completed"
      : order.purchaseOrders.length > 0
      ? "A Purchase Order has already been generated"
      : null;

    // Keep only the latest approved quote per (supplierId, lineItemId) and assign
    // a stable per-supplier anonymization index across all line items.
    const sortedRaw = [...order.supplierQuotes]
      .map((q, index) => ({ q, index, ts: toTimestamp((q as any).createdAt) }))
      .sort((a, b) => (b.ts !== a.ts ? b.ts - a.ts : a.index - b.index));

    const seenKeys = new Set<string>();
    const latestQuotes: typeof order.supplierQuotes = [];
    for (const { q } of sortedRaw) {
      const key = `${q.supplierId}:${q.lineItemId ?? q.id}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      latestQuotes.push(q);
    }

    const supplierIndexMap = new Map<string, number>();
    for (const q of latestQuotes) {
      if (!supplierIndexMap.has(q.supplierId)) {
        supplierIndexMap.set(q.supplierId, supplierIndexMap.size);
      }
    }

    const quotes = latestQuotes.map((quote) => {
      const supplierIdx = supplierIndexMap.get(quote.supplierId) ?? 0;
      const buyerUnitPrice = Number(quote.buyerUnitPrice ?? quote.unitPrice);
      const quantity = quote.quantity ?? quote.lineItem.quantity;
      const gstRatePercent = quote.gstRatePercent !== null ? Number(quote.gstRatePercent) : 18;
      const lineSubtotal = Number(quote.lineSubtotal ?? (buyerUnitPrice * quantity));
      const gstAmount = Number(quote.gstAmount ?? Math.round(((lineSubtotal * gstRatePercent) / 100 + Number.EPSILON) * 100) / 100);
      const lineTotal = Number(quote.lineTotal ?? (lineSubtotal + gstAmount));

      const isSelected =
        order.selectedQuoteId === quote.id ||
        (order.selectedSupplierId === quote.supplierId && Boolean(order.quoteSelectionCompletedAt));

      const qAny = quote as any;
      const freightCharges = qAny.freightCharges != null ? Number(qAny.freightCharges) : null;
      const loadingCharges = qAny.loadingCharges != null ? Number(qAny.loadingCharges) : null;
      const unloadingCharges = qAny.unloadingCharges != null ? Number(qAny.unloadingCharges) : null;
      const otherCharges = qAny.otherCharges != null ? Number(qAny.otherCharges) : null;
      const dispatchDate = formatDispatchDateIn(qAny.dispatchDate ?? null);
      const chargesGst = calculateQuoteChargesGst({
        freightCharges,
        loadingCharges,
        unloadingCharges,
        otherCharges,
      });

      return {
        id: quote.id,
        supplierId: quote.supplierId,
        supplierName: getSupplierDisplayName(quote.supplier?.companyName, quote.supplierId, supplierIdx),
        lineItemId: quote.lineItemId,
        materialName: quote.lineItem.product.name,
        quantity,
        unit: quote.lineItem.product.unit,
        buyerUnitPrice,
        currency: quote.currency,
        leadTimeDays: quote.leadTimeDays,
        freightCharges,
        loadingCharges,
        unloadingCharges,
        otherCharges,
        chargesSubtotal: chargesGst.chargesSubtotal,
        chargesGstAmount: chargesGst.chargesGstAmount,
        chargesTotal: chargesGst.chargesTotal,
        dispatchDate,
        lineSubtotal,
        gstRatePercent,
        gstAmount,
        lineTotal,
        sentToBuyerAt: quote.sentToBuyerAt,
        isSelected,
      };
    });

    const totalOrderItemCount = Array.isArray((order as any).items)
      ? (order as any).items.length
      : new Set(quotes.map((q) => q.lineItemId)).size;

    const groupedBySupplier = new Map<string, typeof quotes>();
    for (const q of quotes) {
      const list = groupedBySupplier.get(q.supplierId) ?? [];
      list.push(q);
      groupedBySupplier.set(q.supplierId, list);
    }

    const supplierSummaries = Array.from(groupedBySupplier.entries())
      .map(([supplierId, lines]) => {
        const itemsSubtotal = roundCurrency(lines.reduce((sum, l) => sum + l.lineSubtotal, 0));
        const itemsGst = roundCurrency(lines.reduce((sum, l) => sum + l.gstAmount, 0));
        const itemsTotal = roundCurrency(lines.reduce((sum, l) => sum + l.lineTotal, 0));
        const quoteWithExtras =
          lines.find(
            (l) =>
              l.freightCharges != null ||
              l.loadingCharges != null ||
              l.unloadingCharges != null ||
              l.otherCharges != null ||
              l.dispatchDate != null
          ) ?? lines[0];

        const chargesSubtotal = quoteWithExtras?.chargesSubtotal ?? 0;
        const chargesGstAmount = quoteWithExtras?.chargesGstAmount ?? 0;
        const chargesTotal = quoteWithExtras?.chargesTotal ?? 0;
        const grandTotal = roundCurrency(itemsTotal + chargesTotal);
        const leadTimeDays =
          lines.reduce<number | null>(
            (maxLead, l) => (l.leadTimeDays != null ? Math.max(maxLead ?? 0, l.leadTimeDays) : maxLead),
            null
          ) ?? null;

        return {
          supplierId,
          supplierName: lines[0].supplierName,
          representativeQuoteId: lines[0].id,
          quotedItemCount: new Set(lines.map((l) => l.lineItemId)).size,
          totalOrderItemCount,
          itemsSubtotal,
          itemsGst,
          itemsTotal,
          freightCharges: quoteWithExtras?.freightCharges ?? null,
          loadingCharges: quoteWithExtras?.loadingCharges ?? null,
          unloadingCharges: quoteWithExtras?.unloadingCharges ?? null,
          otherCharges: quoteWithExtras?.otherCharges ?? null,
          chargesSubtotal,
          chargesGstAmount,
          chargesTotal,
          grandTotal,
          dispatchDate: quoteWithExtras?.dispatchDate ?? null,
          leadTimeDays,
          isSelected: lines.some((l) => l.isSelected),
          lines,
        };
      })
      .sort((a, b) => a.grandTotal - b.grandTotal);

    return NextResponse.json({
      orderId: order.id,
      enquiryId: order.enquiryId ?? order.id,
      status: order.status,
      isLocked,
      lockReason,
      selectedSupplierId: order.selectedSupplierId,
      selectedQuoteId: order.selectedQuoteId,
      totalOrderItemCount,
      quotes,
      supplierSummaries,
    });
  } catch (error) {
    console.error("Failed to load buyer quotes:", error);
    return NextResponse.json({ error: "Failed to load quotations" }, { status: 500 });
  }
}
