import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { waitUntil } from "@vercel/functions";
import {
  calculateLineGst,
  isSupplierApproved,
  parseOptionalDispatchDate,
  parseOptionalQuoteCharge,
  parseQuotedPrice,
  resolveSitePincode,
  supplierApprovalMessage,
  syncSupplierListingPriceFromQuote,
  type SyncSupplierListingPriceResult,
} from "@matsrc/db";
import { PrismaService } from "src/prisma/prisma.service";
import { SupplierContextService } from "src/supplier/supplier-context.service";
import { formatDate } from "src/supplier/utils";
import { CreateQuoteDto } from "./dto/create-quote.dto";
import { BestPriceSelectionService } from "./best-price-selection.service";
import { NotificationService } from "src/notifications/notification.service";
import { WhatsAppAlertService } from "src/notifications/whatsapp-alerts/whatsapp-alert.service";
import { QuoteReceivedNotificationService } from "src/notification-engine/whatsapp/quote-received-notification.service";

@Injectable()
export class RfqsService {
  private readonly logger = new Logger(RfqsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly supplierContext: SupplierContextService,
    private readonly bestPriceSelectionService: BestPriceSelectionService,
    private readonly notificationService: NotificationService,
    private readonly whatsAppAlertService: WhatsAppAlertService,
    private readonly quoteReceivedNotificationService: QuoteReceivedNotificationService
  ) {}

  // Mirrors the equivalent fix in apps/supplier/lib/supplier-data.ts's
  // getSupplierRfqs — the builder-facing "Quick Material Request" form
  // submits into the ordinary cart/checkout enquiry pipeline (Order/
  // OrderItem) rather than creating a QuickRequest row, and no builder UI
  // calls POST /builder/rfqs, so QuickRequest stays empty while real PLACED
  // enquiries keep arriving. Surface both sources here for the same reason.
  async findAll(user: any) {
    const { user: dbUser, supplierProfile } = await this.supplierContext.getOrCreateSupplier(user.userId, user.email, user.name);
    if (!isSupplierApproved(dbUser.kycStatus)) {
      return [];
    }

    const [rfqs, pendingEnquiryItems] = await Promise.all([
      this.prisma.quickRequest.findMany({
        include: {
          quotes: {
            where: { supplierId: supplierProfile.id },
            orderBy: { createdAt: "desc" },
            take: 1,
          },
        },
        orderBy: { createdAt: "desc" },
        take: 20,
      }),
      this.prisma.orderItem.findMany({
        where: {
          OR: [
            { supplierId: supplierProfile.id },
            { candidates: { some: { supplierId: supplierProfile.id, status: "PENDING" } } },
          ],
          order: {
            status: { in: ["PLACED", "PROCESSING"] },
            paymentStatus: { not: "PAID" },
            purchaseOrders: { none: {} },
          },
        },
        include: {
          product: true,
          order: { include: { site: { select: { pincode: true } } } },
          supplierQuotes: {
            where: { supplierId: supplierProfile.id },
            orderBy: { createdAt: "desc" },
            take: 1,
          },
        },
        orderBy: { order: { createdAt: "desc" } },
        take: 20,
      }),
    ]);

    const rfqCards = rfqs.map((rfq) => ({
      id: rfq.id,
      material: rfq.materialName,
      quantity: rfq.quantity,
      pincode: rfq.pincode,
      dueBy: formatDate(new Date(rfq.createdAt.getTime() + 24 * 60 * 60 * 1000)),
      latestQuote: rfq.quotes[0]
        ? {
            price: rfq.quotes[0].price.toString(),
            validUntil: rfq.quotes[0].validUntil?.toISOString() ?? null,
          }
        : null,
      source: "RFQ" as const,
    }));

    const enquiryCards = pendingEnquiryItems.map((item) => ({
      id: item.orderId,
      // Meaningful Enquiry ID (e.g. "ABC-SITE01-000123") — see
      // packages/db/lib/enquiry-id.ts. Falls back to the raw order id for
      // pre-migration orders.
      enquiryId: item.order.enquiryId ?? item.orderId,
      material: item.product.name,
      quantity: `${item.quantity} ${item.product.unit}`,
      pincode: resolveSitePincode(item.order.site, item.order.deliveryAddress) ?? "Not specified",
      dueBy: formatDate(item.deliveryDate ?? item.order.deliveryDate),
      latestQuote: (item as any).supplierQuotes?.[0]
        ? {
            price: (item as any).supplierQuotes[0].unitPrice.toString(),
            validUntil: null,
          }
        : null,
      source: "ENQUIRY" as const,
    }));

    return [...rfqCards, ...enquiryCards];
  }

  async findEnquiryQuotes(enquiryId: string, user: any) {
    const { user: dbUser, supplierProfile } = await this.supplierContext.getOrCreateSupplier(user.userId, user.email, user.name);
    if (!isSupplierApproved(dbUser.kycStatus)) {
      return [];
    }

    const quotes = await this.prisma.supplierQuote.findMany({
      where: {
        enquiryId,
        supplierId: supplierProfile.id,
      },
      orderBy: { createdAt: "desc" },
    });

    return quotes.map((quote) => ({
      id: quote.id,
      enquiryId: quote.enquiryId,
      lineItemId: quote.lineItemId,
      supplierId: quote.supplierId,
      unitPrice: quote.unitPrice.toString(),
      currency: quote.currency,
      leadTimeDays: quote.leadTimeDays,
      createdAt: quote.createdAt,
      // Supplier RFQ Price Revision & GST-Inclusive Order Value — null for
      // pre-migration quotes that predate these columns (see SupplierQuote's
      // doc comment in schema.prisma); the UI must tolerate nulls here.
      quantity: quote.quantity,
      gstRatePercent: quote.gstRatePercent?.toString() ?? null,
      lineSubtotal: quote.lineSubtotal?.toString() ?? null,
      gstAmount: quote.gstAmount?.toString() ?? null,
      lineTotal: quote.lineTotal?.toString() ?? null,
    }));
  }

  async createQuote(rfqId: string, dto: CreateQuoteDto, user: any): Promise<{ id: string; rfqId: string; price: string }> {
    const hasLineQuotes = Array.isArray(dto.lineQuotes) && dto.lineQuotes.length > 0;
    if (hasLineQuotes) {
      return this.createEnquiryLineQuotes(rfqId, dto, user);
    }

    const { user: dbUser, supplierProfile } = await this.supplierContext.getOrCreateSupplier(user.userId, user.email, user.name);
    if (!isSupplierApproved(dbUser.kycStatus)) {
      throw new ForbiddenException(supplierApprovalMessage(dbUser.kycStatus, "submit quotations or respond to RFQs"));
    }
    const rfq = await this.prisma.quickRequest.findUnique({ where: { id: rfqId } });

    if (!rfq) {
      throw new NotFoundException("RFQ not found");
    }

    const quote = await this.prisma.quote.create({
      data: {
        supplierId: supplierProfile.id,
        rfqId,
        price: Number(dto.price),
        validUntil: dto.validUntil ? new Date(dto.validUntil) : null,
        notes: dto.notes?.trim() || null,
      },
    });

    return {
      id: quote.id,
      rfqId: quote.rfqId ?? rfqId,
      price: quote.price.toString(),
    };
  }

  private async createEnquiryLineQuotes(
    enquiryId: string,
    dto: CreateQuoteDto,
    user: any
  ): Promise<{ id: string; rfqId: string; price: string }> {
    const { user: dbUser, supplierProfile } = await this.supplierContext.getOrCreateSupplier(user.userId, user.email, user.name);
    if (!isSupplierApproved(dbUser.kycStatus)) {
      throw new ForbiddenException(supplierApprovalMessage(dbUser.kycStatus, "submit quotations or respond to RFQs"));
    }

    let freightCharges: number | null = null;
    let loadingCharges: number | null = null;
    let unloadingCharges: number | null = null;
    let otherCharges: number | null = null;
    let dispatchDate: Date | null = null;
    try {
      freightCharges = parseOptionalQuoteCharge(dto.freightCharges, "Freight charges");
      loadingCharges = parseOptionalQuoteCharge(dto.loadingCharges, "Loading charges");
      unloadingCharges = parseOptionalQuoteCharge(dto.unloadingCharges, "Unloading charges");
      otherCharges = parseOptionalQuoteCharge(dto.otherCharges, "Other charges");
      dispatchDate = parseOptionalDispatchDate(dto.dispatchDate);
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : "Invalid quotation charges or dispatch date");
    }

    const enquiry = await this.prisma.order.findUnique({
      where: { id: enquiryId },
      include: {
        purchaseOrders: { select: { id: true } },
        items: {
          include: {
            candidates: { select: { supplierId: true, listingId: true } },
            product: { select: { id: true, supplierId: true, canonicalProductId: true } },
          },
        },
      },
    });

    if (!enquiry) {
      throw new NotFoundException("Enquiry not found");
    }

    // Reject quotation submissions against an enquiry that is locked by payment,
    // has a Purchase Order already generated, or has moved to CANCELLED.
    if (
      enquiry.status === "CANCELLED" ||
      enquiry.paymentStatus === "PAID" ||
      (enquiry.purchaseOrders && enquiry.purchaseOrders.length > 0)
    ) {
      throw new BadRequestException("This RFQ is no longer available for quotation.");
    }

    const itemsById = new Map(enquiry.items.map((item) => [item.id, item]));
    const lineQuotes = dto.lineQuotes ?? [];

    if (lineQuotes.length === 0) {
      throw new BadRequestException("At least one line item quote is required.");
    }

    // Validate every line item BEFORE writing anything — a single invalid
    // price must reject the whole submission rather than partially persist
    // some lines (spec §11: "Every required line item has a valid price").
    const resolvedLines = lineQuotes.map((lineQuote) => {
      const item = itemsById.get(lineQuote.lineItemId);
      if (!item) {
        throw new NotFoundException(`Line item ${lineQuote.lineItemId} not found for enquiry`);
      }

      // Authorization: active supplier or eligible candidate supplier may submit quotation
      const isAssigned = item.supplierId === supplierProfile.id;
      const isCandidate = Array.isArray((item as any).candidates) && (item as any).candidates.some((c: any) => c.supplierId === supplierProfile.id);
      if (!isAssigned && !isCandidate) {
        throw new BadRequestException(`You are not authorized to quote line item ${lineQuote.lineItemId}.`);
      }

      // Price validation (spec §12): reject negative/NaN/Infinity/empty/
      // invalid-decimal prices with a clear message, never silently
      // coerce to 0 or drop the line.
      const unitPrice = parseQuotedPrice(lineQuote.unitPrice);
      if (unitPrice === null) {
        throw new BadRequestException(
          `Invalid quoted price for line item ${lineQuote.lineItemId} — price must be a non-negative number.`
        );
      }

      // Quantity (spec §11/§23/Test 8): ALWAYS the RFQ's own OrderItem
      // quantity — the client never supplies (and cannot override) it.
      const quantity = item.quantity;

      // GST (spec §6): resolved per-line-item from the existing
      // OrderItem.taxRatePercent configuration (falls back to
      // DEFAULT_TAX_RATE_PERCENT when absent) — never hard-coded to a
      // single rate for every product.
      const gst = calculateLineGst({
        quantity,
        unitPrice,
        gstRatePercent: item.taxRatePercent !== null && item.taxRatePercent !== undefined ? Number(item.taxRatePercent) : null,
      });

      return { lineQuote, item, gst };
    });

    const { rows: created, syncedListings } = await this.prisma.$transaction(async (tx) => {
      const rows = [] as Array<{ id: string; unitPrice: string }>;
      const synced: SyncSupplierListingPriceResult[] = [];

      for (const { lineQuote, item, gst } of resolvedLines) {
        const quote = await tx.supplierQuote.create({
          data: {
            enquiryId,
            supplierId: supplierProfile.id,
            lineItemId: lineQuote.lineItemId,
            unitPrice: gst.unitPrice,
            currency: (lineQuote.currency || "INR").toUpperCase(),
            leadTimeDays: lineQuote.leadTimeDays,
            quantity: gst.quantity,
            gstRatePercent: gst.gstRatePercent,
            lineSubtotal: gst.lineSubtotal,
            gstAmount: gst.gstAmount,
            lineTotal: gst.lineTotal,
            freightCharges,
            loadingCharges,
            unloadingCharges,
            otherCharges,
            dispatchDate,
            status: "PENDING_ADMIN_REVIEW",
          },
        });

        rows.push({
          id: quote.id,
          unitPrice: quote.unitPrice.toString(),
        });

        if (typeof syncSupplierListingPriceFromQuote === "function") {
          const syncResult = await syncSupplierListingPriceFromQuote(tx as any, {
            supplierId: supplierProfile.id,
            quotedUnitPrice: gst.unitPrice,
            quantity: gst.quantity,
            item: item as any,
          });
          if (syncResult.updated) {
            synced.push(syncResult);
          }
        }
      }

      return { rows, syncedListings: synced };
    });

    if (syncedListings.length > 0 && typeof (this.prisma as any).priceSnapshot?.create === "function") {
      for (const entry of syncedListings) {
        if (entry.basePriceUpdated && entry.newBasePrice != null && entry.productId) {
          void (this.prisma as any).priceSnapshot
            .create({
              data: {
                productId: entry.productId,
                supplierId: entry.supplierId ?? supplierProfile.id,
                canonicalProductId: entry.canonicalProductId ?? undefined,
                price: entry.newBasePrice,
                unit: entry.unit ?? undefined,
                region: supplierProfile.region ?? undefined,
                source: "LISTING",
              },
            })
            .catch(() => {});
        }
      }
    }

    // Record OrderTracking that supplier submitted quotation
    if (this.prisma.orderTracking) {
      await this.prisma.orderTracking
        .create({
          data: {
            orderId: enquiryId,
            status: enquiry.status,
            note: "Supplier submitted quotation for enquiry",
          },
        })
        .catch((err) => {
          this.logger.warn(`Failed to record OrderTracking for quotation on enquiry ${enquiryId}: ${err}`);
        });
    }

    // Notification Engine — quote_received WhatsApp template
    // (QUOTE_RECEIVED event, Meta template ID 1055000930652376). Fires
    // immediately after this supplier's SupplierQuote row(s) have
    // committed — the actual "a supplier has submitted a quotation"
    // business event — independent of whether best-price selection goes on
    // to finalize below (that is a separate, cross-supplier "enough quotes
    // in, auto-confirm" concern; this notification is per-submission). See
    // QuoteReceivedNotificationService's doc comment for the full audit.
    //
    // Scheduled via Vercel's waitUntil() rather than a detached `void`
    // promise — apps/api runs as a Vercel serverless function (see
    // apps/api/api/index.ts / vercel.json), so once this method returns and
    // the HTTP response is sent (or, for the WhatsApp-bot call site, once
    // the bot's own response is sent), Vercel may freeze/terminate the
    // invocation before a merely-`void`'d background promise gets a chance
    // to finish its Meta Graph API round-trip. Mirrors the identical fix
    // already applied to customer_order_status/payment_required at the
    // other call sites in this codebase (see OrdersService.updateStatus /
    // BestPriceSelectionService.selectAndFinalizeIfEligible).
    waitUntil(
      this.quoteReceivedNotificationService
        .notify(
          enquiryId,
          supplierProfile.id,
          created.map((row) => row.id)
        )
        .catch((error) => {
          this.logger.warn(
            `Failed to send quote_received notification for enquiry ${enquiryId} supplier ${supplierProfile.id}: ${error instanceof Error ? error.message : String(error)}`
          );
        })
    );

    const bestPriceResult = await this.bestPriceSelectionService.selectAndFinalizeIfEligible(enquiryId);
    if (bestPriceResult?.finalized) {
      const lineItemSummary = bestPriceResult.lineItems
        .map((line) => `${line.materialName}: ₹${line.unitPrice.toLocaleString("en-IN")}/${line.quantity}`)
        .join(", ");

      void this.notificationService
        .notifyBuilderBestPriceSelected({
          enquiryId,
          bestPriceTotal: bestPriceResult.bestPriceTotal,
          tentativeDeliveryDate: bestPriceResult.tentativeDeliveryDate,
          selectedSupplierId: bestPriceResult.selectedSupplierId,
          selectedSupplierName: bestPriceResult.selectedSupplierName,
          lineItemSummary,
        })
        .catch((error) => {
          this.logger.warn(
            `Failed to queue builder best-price notification for enquiry ${enquiryId}: ${error instanceof Error ? error.message : String(error)}`
          );
        });

      // Additive WhatsApp business alert (RFQ quote-received) — gated by
      // WHATSAPP_ENABLED + per-user opt-in inside WhatsAppAlertService; non-blocking
      // and never throws, alongside the existing notification above.
      void this.whatsAppAlertService
        .sendRfqQuoteReceived({
          userId: enquiry.userId,
          enquiryId,
          bestPriceTotal: bestPriceResult.bestPriceTotal?.toString(),
        })
        .catch((error) => {
          this.logger.warn(
            `Failed to send WhatsApp RFQ quote-received alert for enquiry ${enquiryId}: ${error instanceof Error ? error.message : String(error)}`
          );
        });
    }

    const latest = created[created.length - 1];
    return {
      id: latest?.id ?? enquiryId,
      rfqId: enquiryId,
      price: latest?.unitPrice ?? Number(dto.price || 0).toString(),
    };
  }
}
