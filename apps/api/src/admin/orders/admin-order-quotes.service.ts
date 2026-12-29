import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "src/prisma/prisma.service";
import { MarkupService } from "src/admin/markup/markup.service";
import {
  calculateLineGst,
  calculateQuoteChargesGst,
  formatDispatchDateIn,
  isSupplierApproved,
  roundCurrency,
  sortLineItemsByCartOrder,
  SupplierQuoteStatus,
} from "@matsrc/db";
import { MarkupType, ReviewAction, ReviewSupplierQuoteDto, ReviewSupplierQuotesBatchDto } from "./dto/review-supplier-quote.dto";

function toTimestamp(value: Date | string | null | undefined): number {
  if (!value) return 0;
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Keeps only the most recent quote row per `(supplierId, lineItemId)` so revised
 * supplier rates automatically supersede earlier submissions on Admin screens.
 */
function dedupeLatestQuotesBySupplierLine<
  T extends { id: string; supplierId?: string | null; lineItemId?: string | null; createdAt?: Date | string | null },
>(quotes: T[]): T[] {
  const ordered = quotes
    .map((quote, index) => ({ quote, index, ts: toTimestamp(quote.createdAt) }))
    .sort((a, b) => (b.ts !== a.ts ? b.ts - a.ts : a.index - b.index));

  const seen = new Set<string>();
  const latest: T[] = [];
  for (const { quote } of ordered) {
    const key = `${quote.supplierId || quote.id}:${quote.lineItemId ?? quote.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    latest.push(quote);
  }
  return latest;
}

@Injectable()
export class AdminOrderQuotesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly markupService: MarkupService
  ) {}

  async listOrders() {
    const orders = await this.prisma.order.findMany({
      orderBy: { createdAt: "desc" },
      include: {
        user: { select: { id: true, name: true, email: true, phone: true } },
        items: {
          include: {
            product: {
              select: { id: true, name: true, unit: true, category: { select: { name: true } } },
            },
          },
        },
        purchaseOrders: {
          select: { id: true, poNumber: true, status: true },
        },
        supplierQuotes: {
          select: {
            id: true,
            supplierId: true,
            lineItemId: true,
            status: true,
            unitPrice: true,
            buyerUnitPrice: true,
            createdAt: true,
          },
          orderBy: { createdAt: "desc" },
        },
      },
    });

    return orders.map((order) => {
      // Dedupe revisions per (supplier, lineItem), then group by supplier
      const latestLineQuotes = dedupeLatestQuotesBySupplierLine(order.supplierQuotes as any[]);
      const supplierQuoteMap = new Map<string, { statuses: Set<string> }>();
      for (const q of latestLineQuotes) {
        const sId = (q as any).supplierId || q.id;
        if (!supplierQuoteMap.has(sId)) {
          supplierQuoteMap.set(sId, { statuses: new Set() });
        }
        supplierQuoteMap.get(sId)!.statuses.add(q.status);
      }

      let pendingReviewCount = 0;
      let sentToBuyerCount = 0;

      for (const [, { statuses }] of supplierQuoteMap) {
        if (statuses.has(SupplierQuoteStatus.SENT_TO_BUYER)) {
          sentToBuyerCount++;
        } else if (statuses.has(SupplierQuoteStatus.PENDING_ADMIN_REVIEW)) {
          pendingReviewCount++;
        }
      }

      return {
        id: order.id,
        orderNumber: order.orderNumber,
        enquiryId: order.enquiryId ?? order.id,
        status: order.status,
        paymentStatus: order.paymentStatus,
        createdAt: order.createdAt,
        builder: order.user ? { name: order.user.name, email: order.user.email, phone: order.user.phone } : null,
        itemCount: order.items.length,
        items: sortLineItemsByCartOrder(order.items, (i) => ({
          sortOrder: (i as any).sortOrder ?? null,
          productName: i.product.name,
          category: (i.product as any).category?.name ?? null,
        })).map((i) => ({
          id: i.id,
          name: i.product.name,
          quantity: i.quantity,
          unit: i.product.unit,
        })),
        totalQuotesCount: supplierQuoteMap.size,
        pendingReviewCount,
        sentToBuyerCount,
        isLocked:
          order.status === "CANCELLED" || order.paymentStatus === "PAID" || order.purchaseOrders.length > 0,
      };
    });
  }

  async getQuotes(orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        user: { select: { id: true, name: true, email: true, phone: true } },
        items: {
          include: {
            product: {
              select: {
                id: true,
                name: true,
                unit: true,
                categoryId: true,
                category: { select: { name: true } },
              },
            },
          },
        },
        purchaseOrders: {
          select: { id: true, poNumber: true, status: true, version: true },
          orderBy: { version: "desc" },
        },
        supplierQuotes: {
          include: {
            supplier: { select: { id: true, companyName: true } },
            lineItem: {
              include: {
                product: { select: { id: true, name: true, unit: true, categoryId: true } },
              },
            },
          },
          orderBy: { createdAt: "desc" },
        },
      },
    });

    if (!order) {
      throw new NotFoundException("Order not found");
    }

    const isLocked =
      order.status === "CANCELLED" || order.paymentStatus === "PAID" || order.purchaseOrders.length > 0;
    const latestQuotes = dedupeLatestQuotesBySupplierLine(order.supplierQuotes as any[]);

    const mappedQuotes = await Promise.all(
      latestQuotes.map(async (quote) => {
        const supplierUnitPrice = Number(quote.unitPrice);
        let buyerUnitPrice = quote.buyerUnitPrice !== null ? Number(quote.buyerUnitPrice) : null;
        let markupPercent = quote.markupPercent !== null ? Number(quote.markupPercent) : null;
        let markupAmount = quote.markupAmount !== null ? Number(quote.markupAmount) : null;

        // If not reviewed yet, resolve the system-suggested markup for preview
        if (buyerUnitPrice === null || markupPercent === null) {
          try {
            const suggested = await this.markupService.resolveMarkupForProduct({
              productId: quote.lineItem.product.id,
              categoryId: quote.lineItem.product.categoryId,
              supplierUnitPrice,
            });
            if (suggested) {
              buyerUnitPrice = suggested.buyerUnitPrice;
              markupPercent = suggested.markupPercent;
              markupAmount = suggested.markupAmount;
            } else {
              buyerUnitPrice = supplierUnitPrice;
              markupPercent = 0;
              markupAmount = 0;
            }
          } catch {
            buyerUnitPrice = supplierUnitPrice;
            markupPercent = 0;
            markupAmount = 0;
          }
        }

        const quantity = quote.quantity ?? quote.lineItem.quantity;
        const gstRatePercent = quote.gstRatePercent !== null ? Number(quote.gstRatePercent) : 18;
        const buyerGst = calculateLineGst({
          quantity,
          unitPrice: buyerUnitPrice,
          gstRatePercent,
        });

        const isCurrentlySelected =
          order.selectedQuoteId === quote.id ||
          (order.selectedSupplierId === quote.supplierId && quote.status === SupplierQuoteStatus.SENT_TO_BUYER);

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
          enquiryId: quote.enquiryId,
          supplierId: quote.supplierId,
          supplierName: quote.supplier?.companyName ?? "Unknown Supplier",
          lineItemId: quote.lineItemId,
          materialName: quote.lineItem.product.name,
          quantity,
          unit: quote.lineItem.product.unit,
          supplierUnitPrice,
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
          status: quote.status,
          sentToBuyerAt: quote.sentToBuyerAt,
          reviewedByAdminId: quote.reviewedByAdminId,
          adminNotes: quote.adminNotes,
          createdAt: quote.createdAt,
          // Pricing breakdown
          markupPercent,
          markupAmount,
          buyerUnitPrice,
          buyerLineSubtotal: buyerGst.lineSubtotal,
          gstRatePercent,
          buyerGstAmount: buyerGst.gstAmount,
          buyerLineTotal: buyerGst.lineTotal,
          isCurrentlySelected,
        };
      })
    );

    const totalOrderItemCount = order.items.length;
    const bySupplier = new Map<string, typeof mappedQuotes>();
    for (const q of mappedQuotes) {
      const list = bySupplier.get(q.supplierId) ?? [];
      list.push(q);
      bySupplier.set(q.supplierId, list);
    }

    const supplierSummaries = Array.from(bySupplier.entries())
      .map(([supplierId, supplierLines]) => {
        const orderItemById = new Map(order.items.map((oi) => [oi.id, oi]));
        const orderedSupplierLines = sortLineItemsByCartOrder(supplierLines, (q) => {
          const oi = orderItemById.get(q.lineItemId);
          return {
            sortOrder: (oi as any)?.sortOrder ?? null,
            productName: q.materialName,
            category: (oi?.product as any)?.category?.name ?? null,
          };
        });
        const activeLines = orderedSupplierLines.filter((q) => q.status !== SupplierQuoteStatus.REJECTED);
        const linesForTotals = activeLines.length > 0 ? activeLines : orderedSupplierLines;

        const supplierBaseSubtotal = roundCurrency(
          linesForTotals.reduce((sum, q) => sum + q.supplierUnitPrice * q.quantity, 0)
        );
        const buyerItemsSubtotal = roundCurrency(linesForTotals.reduce((sum, q) => sum + q.buyerLineSubtotal, 0));
        const buyerItemsGst = roundCurrency(linesForTotals.reduce((sum, q) => sum + q.buyerGstAmount, 0));
        const buyerItemsTotal = roundCurrency(linesForTotals.reduce((sum, q) => sum + q.buyerLineTotal, 0));

        // Order-level charges are stored identically on every line of a supplier submission; count once per supplier.
        const quoteWithExtras =
          linesForTotals.find(
            (q) =>
              q.freightCharges != null ||
              q.loadingCharges != null ||
              q.unloadingCharges != null ||
              q.otherCharges != null ||
              q.dispatchDate != null
          ) ?? linesForTotals[0];

        const freightCharges = quoteWithExtras?.freightCharges ?? null;
        const loadingCharges = quoteWithExtras?.loadingCharges ?? null;
        const unloadingCharges = quoteWithExtras?.unloadingCharges ?? null;
        const otherCharges = quoteWithExtras?.otherCharges ?? null;
        const chargesSubtotal = quoteWithExtras?.chargesSubtotal ?? 0;
        const chargesGstAmount = quoteWithExtras?.chargesGstAmount ?? 0;
        const chargesTotal = quoteWithExtras?.chargesTotal ?? 0;

        const buyerGrandTotal = roundCurrency(buyerItemsTotal + chargesTotal);
        const totalGrossMargin = roundCurrency(buyerItemsSubtotal - supplierBaseSubtotal);

        const latestSubmittedAt = supplierLines.reduce<Date | string | null>((latest, q) => {
          return toTimestamp(q.createdAt) >= toTimestamp(latest) ? q.createdAt : latest;
        }, null);

        const leadTimeDays =
          linesForTotals.reduce<number | null>(
            (maxLead, q) => (q.leadTimeDays != null ? Math.max(maxLead ?? 0, q.leadTimeDays) : maxLead),
            null
          ) ?? null;

        const sentToBuyerCount = supplierLines.filter((q) => q.status === SupplierQuoteStatus.SENT_TO_BUYER).length;
        const pendingReviewCount = supplierLines.filter(
          (q) => q.status === SupplierQuoteStatus.PENDING_ADMIN_REVIEW
        ).length;
        const rejectedCount = supplierLines.filter((q) => q.status === SupplierQuoteStatus.REJECTED).length;

        return {
          supplierId,
          supplierName: supplierLines[0]?.supplierName ?? "Unknown Supplier",
          latestSubmittedAt,
          quotedItemCount: new Set(supplierLines.map((q) => q.lineItemId)).size,
          totalOrderItemCount,
          supplierBaseSubtotal,
          buyerItemsSubtotal,
          buyerItemsGst,
          buyerItemsTotal,
          freightCharges,
          loadingCharges,
          unloadingCharges,
          otherCharges,
          chargesSubtotal,
          chargesGstAmount,
          chargesTotal,
          dispatchDate: quoteWithExtras?.dispatchDate ?? null,
          leadTimeDays,
          buyerGrandTotal,
          totalGrossMargin,
          sentToBuyerCount,
          pendingReviewCount,
          rejectedCount,
          isCurrentlySelected: supplierLines.some((q) => q.isCurrentlySelected),
        };
      })
      .sort((a, b) => a.buyerGrandTotal - b.buyerGrandTotal);

    return {
      orderId: order.id,
      enquiryId: order.enquiryId ?? order.id,
      status: order.status,
      paymentStatus: order.paymentStatus,
      isLocked,
      lockReason:
        order.status === "CANCELLED"
          ? "Enquiry has been cancelled."
          : order.paymentStatus === "PAID"
          ? "Payment completed"
          : order.purchaseOrders.length > 0
          ? "Purchase Order generated"
          : null,
      selectedSupplierId: order.selectedSupplierId,
      selectedQuoteId: order.selectedQuoteId,
      builder: order.user ? { name: order.user.name, email: order.user.email, phone: order.user.phone } : null,
      items: sortLineItemsByCartOrder(order.items, (i) => ({
        sortOrder: (i as any).sortOrder ?? null,
        productName: i.product.name,
        category: (i.product as any).category?.name ?? null,
      })).map((i) => ({
        id: i.id,
        productId: i.product.id,
        name: i.product.name,
        quantity: i.quantity,
        unit: i.product.unit,
      })),
      quotes: sortLineItemsByCartOrder(mappedQuotes, (q) => {
        const oi = order.items.find((item) => item.id === q.lineItemId);
        return {
          sortOrder: (oi as any)?.sortOrder ?? null,
          productName: q.materialName,
          category: (oi?.product as any)?.category?.name ?? null,
        };
      }),
      supplierSummaries,
    };
  }

  private async ensureOrderUnlocked(orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        purchaseOrders: { select: { id: true } },
      },
    });

    if (!order) {
      throw new NotFoundException("Order not found");
    }

    if (order.status === "CANCELLED") {
      throw new BadRequestException("This enquiry has been cancelled and quotations are locked.");
    }

    if (order.paymentStatus === "PAID" || order.purchaseOrders.length > 0) {
      throw new BadRequestException(
        "This order is locked because payment has been completed or a Purchase Order has already been generated."
      );
    }

    return order;
  }

  private async supersedeOlderRevisions(orderId: string, quote: { id: string; supplierId?: string | null; lineItemId?: string | null }) {
    if (!quote.supplierId || !quote.lineItemId || typeof this.prisma.supplierQuote.updateMany !== "function") {
      return;
    }

    await this.prisma.supplierQuote.updateMany({
      where: {
        enquiryId: orderId,
        supplierId: quote.supplierId,
        lineItemId: quote.lineItemId,
        id: { not: quote.id },
        status: { in: [SupplierQuoteStatus.PENDING_ADMIN_REVIEW, SupplierQuoteStatus.SENT_TO_BUYER] },
      },
      data: {
        status: SupplierQuoteStatus.REJECTED,
      },
    });
  }

  private async applySingleQuoteReview(
    orderId: string,
    quoteId: string,
    dto: Omit<ReviewSupplierQuoteDto, "action"> & { action: ReviewAction },
    adminUserId: string
  ) {
    const quote = await this.prisma.supplierQuote.findFirst({
      where: { id: quoteId, enquiryId: orderId },
      include: {
        lineItem: { include: { product: true } },
        supplier: { include: { user: { select: { kycStatus: true } } } },
      },
    });

    if (!quote) {
      throw new NotFoundException("Supplier quote not found for this order");
    }

    if (dto.action === ReviewAction.REJECT) {
      const updated = await this.prisma.supplierQuote.update({
        where: { id: quoteId },
        data: {
          status: SupplierQuoteStatus.REJECTED,
          reviewedByAdminId: adminUserId,
          adminNotes: dto.adminNotes ?? null,
        },
      });

      await this.supersedeOlderRevisions(orderId, quote);

      return {
        success: true,
        action: "REJECTED",
        quote: {
          id: updated.id,
          status: updated.status,
          adminNotes: updated.adminNotes,
        },
      };
    }

    // Handle SEND_TO_BUYER
    if (
      quote.supplier?.user?.kycStatus !== undefined &&
      !isSupplierApproved(quote.supplier.user.kycStatus)
    ) {
      throw new BadRequestException(
        "Cannot send this quotation to the buyer because the vendor is not approved by Admin."
      );
    }
    const supplierUnitPrice = Number(quote.unitPrice);
    let buyerUnitPrice: number;
    let markupPercent: number;
    let markupAmount: number;

    const hasValidFlatAmount =
      dto.markupAmount !== undefined && Number.isFinite(dto.markupAmount) && dto.markupAmount >= 0;
    const hasValidBuyerPrice =
      dto.buyerUnitPrice !== undefined && Number.isFinite(dto.buyerUnitPrice) && dto.buyerUnitPrice >= 0;
    const hasValidPercent =
      dto.markupPercent !== undefined && Number.isFinite(dto.markupPercent) && dto.markupPercent >= 0;

    if (dto.markupType === MarkupType.FLAT && hasValidFlatAmount) {
      markupAmount = roundCurrency(dto.markupAmount!);
      buyerUnitPrice = roundCurrency(supplierUnitPrice + markupAmount);
      markupPercent =
        supplierUnitPrice > 0 ? roundCurrency((markupAmount / supplierUnitPrice) * 100) : 0;
    } else if (dto.markupType !== MarkupType.PERCENT && hasValidBuyerPrice) {
      buyerUnitPrice = roundCurrency(dto.buyerUnitPrice!);
      markupAmount = Math.max(0, roundCurrency(buyerUnitPrice - supplierUnitPrice));
      markupPercent =
        supplierUnitPrice > 0 ? roundCurrency((markupAmount / supplierUnitPrice) * 100) : 0;
    } else if (hasValidPercent) {
      markupPercent = roundCurrency(dto.markupPercent!);
      buyerUnitPrice = roundCurrency(supplierUnitPrice * (1 + markupPercent / 100));
      markupAmount = roundCurrency(buyerUnitPrice - supplierUnitPrice);
    } else {
      const suggested = await this.markupService.resolveMarkupForProduct({
        productId: quote.lineItem.product.id,
        categoryId: quote.lineItem.product.categoryId,
        supplierUnitPrice,
      }).catch(() => null);

      buyerUnitPrice = suggested?.buyerUnitPrice ?? supplierUnitPrice;
      markupPercent = suggested?.markupPercent ?? 0;
      markupAmount = suggested?.markupAmount ?? 0;
    }

    const quantity = quote.quantity ?? quote.lineItem.quantity;
    const gstRatePercent = quote.gstRatePercent !== null ? Number(quote.gstRatePercent) : 18;
    const lineGst = calculateLineGst({
      quantity,
      unitPrice: buyerUnitPrice,
      gstRatePercent,
    });

    const updated = await this.prisma.supplierQuote.update({
      where: { id: quoteId },
      data: {
        status: SupplierQuoteStatus.SENT_TO_BUYER,
        sentToBuyerAt: new Date(),
        reviewedByAdminId: adminUserId,
        adminNotes: dto.adminNotes ?? null,
        buyerUnitPrice,
        markupPercent,
        markupAmount,
        lineSubtotal: lineGst.lineSubtotal,
        gstAmount: lineGst.gstAmount,
        lineTotal: lineGst.lineTotal,
      },
    });

    await this.supersedeOlderRevisions(orderId, quote);

    return {
      success: true,
      action: "SENT_TO_BUYER",
      quote: {
        id: updated.id,
        status: updated.status,
        sentToBuyerAt: updated.sentToBuyerAt,
        buyerUnitPrice: Number(updated.buyerUnitPrice),
        markupPercent: Number(updated.markupPercent),
        markupAmount: Number(updated.markupAmount),
        lineTotal: Number(updated.lineTotal),
      },
    };
  }

  async reviewQuote(orderId: string, quoteId: string, dto: ReviewSupplierQuoteDto, adminUserId: string) {
    await this.ensureOrderUnlocked(orderId);
    return this.applySingleQuoteReview(orderId, quoteId, dto, adminUserId);
  }

  async reviewBatch(orderId: string, dto: ReviewSupplierQuotesBatchDto, adminUserId: string) {
    await this.ensureOrderUnlocked(orderId);
    const results = [];
    for (const item of dto.items) {
      results.push(
        await this.applySingleQuoteReview(
          orderId,
          item.quoteId,
          {
            action: dto.action,
            markupType: item.markupType,
            markupPercent: item.markupPercent,
            markupAmount: item.markupAmount,
            buyerUnitPrice: item.buyerUnitPrice,
            adminNotes: item.adminNotes,
          },
          adminUserId
        )
      );
    }
    return {
      success: true,
      action: dto.action === ReviewAction.REJECT ? "REJECTED" : "SENT_TO_BUYER",
      count: results.length,
      quotes: results.map((r) => r.quote),
    };
  }
}
