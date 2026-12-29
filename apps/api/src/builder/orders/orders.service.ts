import { Injectable, BadRequestException, NotFoundException, Logger } from "@nestjs/common";
import { waitUntil } from "@vercel/functions";
import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  createSupplierAnonymizer,
  generateEnquiryId,
  isSupplierApproved,
  sanitizeOrderTrackingNote,
} from "@matsrc/db";
import { PrismaService } from "src/prisma/prisma.service";
import { formatCurrency, formatDate, humanizeToken } from "src/supplier/utils";
import { BuilderContextService } from "src/builder/builder-context.service";
import { CreateOrderDto } from "./dto/create-order.dto";
import { NotificationService } from "src/notifications/notification.service";
import { UpsertOrderRatingDto } from "./dto/upsert-order-rating.dto";
import { WhatsAppLifecycleService } from "src/whatsapp/lifecycle/whatsapp-lifecycle.service";
import { SupplierRfqReceivedNotificationService } from "src/notification-engine/whatsapp/supplier-rfq-received-notification.service";
import { MarkupService } from "src/admin/markup/markup.service";

function resolveUnitPrice(product: any, quantity: number) {
  const tiers = Array.isArray(product.pricingTiers) ? product.pricingTiers : [];
  const matchedTier = tiers.find((tier: any) => quantity >= tier.minQty && quantity <= tier.maxQty);
  return Number(matchedTier?.tierPrice ?? product.basePrice);
}

// Order reference number is always the LAST path segment on the buyer
// website — route moved from /orders/[id]/payment -> /orders/payment/[id].
function getPaymentLink(orderId: string) {
  return `/orders/payment/${orderId}`;
}

@Injectable()
export class BuilderOrdersService {
  private readonly logger = new Logger(BuilderOrdersService.name);
  private static readonly RATING_EDIT_WINDOW_MS = 72 * 60 * 60 * 1000;

  constructor(
    private readonly prisma: PrismaService,
    private readonly builderContext: BuilderContextService,
    private readonly notificationService: NotificationService,
    private readonly whatsAppLifecycleService: WhatsAppLifecycleService,
    private readonly supplierRfqReceivedNotificationService: SupplierRfqReceivedNotificationService,
    private readonly markupService: MarkupService
  ) {}

  async findAll(userCtx: any) {
    const { user } = await this.builderContext.getOrCreateBuilder(userCtx.userId, userCtx.email, userCtx.name);

    const orders = await this.prisma.order.findMany({
      where: { userId: user.id },
      select: {
        id: true,
        enquiryId: true,
        orderNumber: true,
        status: true,
        paymentStatus: true,
        totalAmount: true,
        createdAt: true,
        items: {
          select: {
            id: true,
            product: {
              select: {
                supplier: {
                  select: {
                    id: true,
                    companyName: true,
                  },
                },
              },
            },
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    const anonymizer = createSupplierAnonymizer();
    return orders.map((order, idx) => {
      const supplier = order.items[0]?.product.supplier;
      return {
        id: order.id,
        // Business Number (e.g. "EQ/2604/00001") — falls back to the raw
        // order id for pre-migration orders. See
        // packages/db/lib/business-number.ts.
        enquiryId: order.enquiryId ?? order.id,
        orderNumber: order.orderNumber ?? null,
        status: order.status,
        paymentStatus: order.paymentStatus,
        itemCount: order.items.length,
        total: Number(order.totalAmount),
        totalLabel: formatCurrency(order.totalAmount.toString()),
        createdAt: order.createdAt,
        supplierName: anonymizer.getLabel(supplier?.companyName, supplier?.id, idx),
        paymentLinkAvailable: order.status === OrderStatus.PROCESSING && order.paymentStatus === PaymentStatus.PENDING,
        paymentLink: getPaymentLink(order.id),
      };
    });
  }

  async findOne(userCtx: any, id: string) {
    const { user } = await this.builderContext.getOrCreateBuilder(userCtx.userId, userCtx.email, userCtx.name);

    const order = await this.prisma.order.findFirst({
      where: { id, userId: user.id },
      select: {
        id: true,
        enquiryId: true,
        orderNumber: true,
        status: true,
        paymentMethod: true,
        paymentStatus: true,
        totalAmount: true,
        deliveryDate: true,
        items: {
          select: {
            id: true,
            quantity: true,
            unitPrice: true,
            product: {
              select: {
                name: true,
                unit: true,
                supplier: {
                  select: {
                    id: true,
                    companyName: true,
                  },
                },
              },
            },
          },
        },
        tracking: {
          select: {
            id: true,
            status: true,
            note: true,
            recordedAt: true,
          },
          orderBy: { recordedAt: "asc" },
        },
      },
    });

    if (!order) {
      throw new NotFoundException("Order not found");
    }

    const anonymizer = createSupplierAnonymizer();
    const firstSupplier = order.items[0]?.product.supplier;

    return {
      id: order.id,
      enquiryId: order.enquiryId ?? order.id,
      orderNumber: order.orderNumber ?? null,
      status: order.status,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      paymentLinkAvailable: order.status === OrderStatus.PROCESSING && order.paymentStatus === PaymentStatus.PENDING,
      paymentLink: getPaymentLink(order.id),
      total: Number(order.totalAmount),
      totalLabel: formatCurrency(order.totalAmount.toString()),
      deliveryDate: formatDate(order.deliveryDate),
      supplierName: anonymizer.getLabel(firstSupplier?.companyName, firstSupplier?.id),
      items: order.items.map((item) => ({
        id: item.id,
        name: item.product.name,
        quantity: item.quantity,
        unit: item.product.unit,
        unitPrice: Number(item.unitPrice),
      })),
      tracking: order.tracking.map((step) => ({
        id: step.id,
        status: step.status,
        label: sanitizeOrderTrackingNote(step.note) || humanizeToken(step.status),
        recordedAt: step.recordedAt,
      })),
    };
  }

  async create(userCtx: any, dto: CreateOrderDto) {
    const { user } = await this.builderContext.getOrCreateBuilder(userCtx.userId, userCtx.email, userCtx.name);

    const cartItems = await this.prisma.cartItem.findMany({
      where: { userId: user.id },
      include: {
        product: {
          include: {
            supplier: { include: { user: { select: { kycStatus: true } } } },
            pricingTiers: { orderBy: { minQty: "asc" } },
          },
        },
      },
    });

    if (!cartItems.length) {
      throw new BadRequestException("Cart is empty");
    }

    // Site-wise purchase reporting: if a siteId was supplied, it must be a
    // real ACTIVE-or-not site owned by this builder — never trust the raw
    // id from the client without checking builderId ownership.
    if (dto.siteId) {
      const site = await this.prisma.site.findFirst({
        where: { id: dto.siteId, builderId: user.id },
        select: { id: true },
      });
      if (!site) {
        throw new BadRequestException("Selected site was not found.");
      }
    }

    const groupedItems = new Map<
      string,
      {
        supplierId: string;
        supplierName: string;
        items: Array<{
          productId: string;
          quantity: number;
          unitPrice: number;
          supplierUnitPrice: number;
          markupPercent: number;
          markupAmount: number;
        }>;
      }
    >();

    for (const item of cartItems) {
      if (!isSupplierApproved((item.product as any).supplier?.user?.kycStatus)) {
        throw new BadRequestException(
          `Product "${item.product.name}" is currently unavailable because its supplier is not approved by Admin.`
        );
      }
      const supplierUnitPrice = resolveUnitPrice(item.product, item.quantity);
      // Admin-Configurable Product Markup: mirrors the identical fix in
      // apps/web/lib/order-checkout.ts (the real production checkout
      // pipeline) — this NestJS BuilderOrdersController.create() path is
      // this app's own equivalent order-creation entry point and must
      // apply the same markup so neither path can leave an order
      // unmarked-up. Missing/disabled configuration fails safe to 0%.
      const markup = await this.markupService
        .resolveMarkupForProduct({
          productId: item.productId,
          categoryId: item.product.categoryId,
          supplierUnitPrice,
        })
        .catch(() => null);
      const resolved = markup ?? { buyerUnitPrice: supplierUnitPrice, markupPercent: 0, markupAmount: 0 };

      const currentGroup = groupedItems.get(item.product.supplierId) ?? {
        supplierId: item.product.supplierId,
        supplierName: item.product.supplier.companyName,
        items: [],
      };

      currentGroup.items.push({
        productId: item.productId,
        quantity: item.quantity,
        unitPrice: resolved.buyerUnitPrice,
        supplierUnitPrice,
        markupPercent: resolved.markupPercent,
        markupAmount: resolved.markupAmount,
      });

      groupedItems.set(item.product.supplierId, currentGroup);
    }

    const createdOrders: Array<{
      id: string;
      enquiryId: string;
      supplierId: string;
      supplierName: string;
      total: number;
      itemCount: number;
      status: OrderStatus;
      itemIds: string[];
    }> = [];
    const anonymizer = createSupplierAnonymizer();

    for (const group of groupedItems.values()) {
      const totalAmount = group.items.reduce((acc, item) => acc + item.unitPrice * item.quantity, 0);

      // Consolidated Enquiry ID (Order.enquiryId): generated inside the
      // same transaction as the Order row so the resolved builder/site/
      // city data and the incremented global serial commit atomically
      // with the enquiry itself — see packages/db/lib/enquiry-id.ts.
      //
      // maxWait/timeout raised above Prisma's 2000ms/5000ms defaults: this
      // transaction does several sequential round-trips (selected-site
      // lookup, row-locked serial increment, then the nested
      // Order/OrderItem/tracking create)
      // against a serverless connection, where real-world latency has been
      // observed to exceed the 5s default and abort mid-flight with
      // Prisma error P2028 ("Transaction already closed") — surfaced to
      // the client as a 500 on checkout (mirrors the identical fix in
      // apps/web/lib/order-checkout.ts).
      const order = await this.prisma.$transaction(async (tx) => {
        const enquiryId = await generateEnquiryId(tx, {
          builderId: user.id,
          builderName: user.name,
          builderEmail: user.email,
          siteId: dto.siteId ?? null,
        });

        return tx.order.create({
          data: {
            userId: user.id,
            enquiryId,
            paymentMethod: dto.paymentMethod ?? PaymentMethod.BANK_TRANSFER,
            status: OrderStatus.PLACED,
            paymentStatus: PaymentStatus.PENDING,
            totalAmount,
            deliveryDate: dto.deliveryDate ? new Date(dto.deliveryDate) : null,
            siteId: dto.siteId ?? undefined,
            items: {
              create: group.items.map((item) => ({
                productId: item.productId,
                supplierId: group.supplierId,
                quantity: item.quantity,
                unitPrice: item.unitPrice,
                // Admin-Configurable Product Markup — frozen snapshot (see
                // OrderItem's schema doc comment).
                supplierUnitPrice: item.supplierUnitPrice,
                markupPercent: item.markupPercent,
                markupAmount: item.markupAmount,
                deliveryDate: dto.deliveryDate ? new Date(dto.deliveryDate) : null,
              })),
            },
            tracking: {
              create: {
                status: OrderStatus.PLACED,
                note: "Pending supplier confirmation",
              },
            },
          },
          select: {
            id: true,
            enquiryId: true,
            totalAmount: true,
            status: true,
            items: {
              select: {
                id: true,
              },
            },
          },
        });
      }, { maxWait: 10000, timeout: 15000 });

      createdOrders.push({
        id: order.id,
        enquiryId: order.enquiryId ?? order.id,
        supplierId: group.supplierId,
        supplierName: anonymizer.getLabel(group.supplierName, group.supplierId, createdOrders.length),
        total: Number(order.totalAmount),
        itemCount: order.items.length,
        status: order.status,
        itemIds: order.items.map((item) => item.id),
      });
    }

    await this.prisma.cartItem.deleteMany({ where: { userId: user.id } });

    for (const order of createdOrders) {
      void this.notificationService.notifySupplierOrderSubmitted(order.id).catch((error) => {
        this.logger.warn(`Failed to queue supplier notification for order ${order.id}: ${error instanceof Error ? error.message : String(error)}`);
      });

      // Additive WhatsApp lifecycle notifications — never block/affect order creation.
      void this.whatsAppLifecycleService.notifyBuilderOrderPlaced(order.id).catch((error) => {
        this.logger.warn(`Failed to send WhatsApp order-placed notification for order ${order.id}: ${error instanceof Error ? error.message : String(error)}`);
      });
      void this.whatsAppLifecycleService.notifySupplierNewEnquiry(order.id, order.supplierId).catch((error) => {
        this.logger.warn(`Failed to send WhatsApp new-enquiry notification for order ${order.id}: ${error instanceof Error ? error.message : String(error)}`);
      });

      // Notification Engine — supplier_quote_alert WhatsApp template
      // (SUPPLIER_RFQ_RECEIVED). Fires ONCE per (order, supplier) covering
      // all line items and candidates on the order. Scheduled via Vercel's
      // waitUntil() rather than a detached `void` promise — see the doc
      // comment on the equivalent customer_order_status call in
      // OrdersService.updateStatus for why this matters on Vercel.
      waitUntil(
        this.supplierRfqReceivedNotificationService.notifyOrder(order.id).catch((error) => {
          this.logger.warn(
            `Failed to send supplier_quote_alert notification for order ${order.id}: ${error instanceof Error ? error.message : String(error)}`
          );
        })
      );
    }

    return { orders: createdOrders };
  }

  async upsertRating(userCtx: any, orderId: string, dto: UpsertOrderRatingDto) {
    const { user } = await this.builderContext.getOrCreateBuilder(userCtx.userId, userCtx.email, userCtx.name);

    const order = await this.prisma.order.findFirst({
      where: { id: orderId, userId: user.id },
      include: {
        items: {
          select: {
            supplierId: true,
          },
          take: 1,
        },
        supplierRating: true,
      },
    });

    if (!order) {
      throw new NotFoundException("Order not found");
    }

    if (order.status !== OrderStatus.DELIVERED) {
      throw new BadRequestException("Ratings can be submitted only after delivery");
    }

    const supplierId = order.items[0]?.supplierId;
    if (!supplierId) {
      throw new BadRequestException("Cannot determine supplier for this order");
    }

    if (order.supplierRating) {
      const canEditUntil = order.supplierRating.createdAt.getTime() + BuilderOrdersService.RATING_EDIT_WINDOW_MS;
      if (Date.now() > canEditUntil) {
        throw new BadRequestException("Rating edit window has expired");
      }

      const rating = await this.prisma.supplierRating.update({
        where: { orderId },
        data: {
          deliveryRating: dto.deliveryRating,
          qualityRating: dto.qualityRating,
          comment: dto.comment?.trim() || null,
        },
      });

      return {
        id: rating.id,
        orderId: rating.orderId,
        supplierId: rating.supplierId,
        deliveryRating: rating.deliveryRating,
        qualityRating: rating.qualityRating,
        comment: rating.comment,
        updated: true,
      };
    }

    const rating = await this.prisma.supplierRating.create({
      data: {
        orderId,
        supplierId,
        builderId: user.id,
        deliveryRating: dto.deliveryRating,
        qualityRating: dto.qualityRating,
        comment: dto.comment?.trim() || null,
      },
    });

    return {
      id: rating.id,
      orderId: rating.orderId,
      supplierId: rating.supplierId,
      deliveryRating: rating.deliveryRating,
      qualityRating: rating.qualityRating,
      comment: rating.comment,
      updated: false,
    };
  }

  async confirmDelivery(userCtx: any, orderId: string, dto?: { receivedDate?: string; receivedBy?: string; notes?: string }) {
    const { user } = await this.builderContext.getOrCreateBuilder(userCtx.userId, userCtx.email, userCtx.name);

    const order = await this.prisma.order.findFirst({
      where: { id: orderId, userId: user.id },
      include: {
        selectedSupplier: { select: { id: true, userId: true, companyName: true } },
      },
    });

    if (!order) {
      throw new NotFoundException("Order not found");
    }

    if (order.status !== OrderStatus.DISPATCHED) {
      throw new BadRequestException(
        `Delivery receipt can only be confirmed for dispatched orders. Current status: ${order.status}`
      );
    }

    const receivedDate =
      dto?.receivedDate?.trim() ||
      new Date().toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
    const receivedBy = dto?.receivedBy?.trim() || user.name || "Site Representative";
    const notes = dto?.notes?.trim() || null;

    const note = `Buyer confirmed material delivery at site (Received by: ${receivedBy} on ${receivedDate})${
      notes ? ` - ${notes}` : ""
    }`;

    const updated = await this.prisma.$transaction(async (tx) => {
      const delivered = await tx.order.update({
        where: { id: order.id },
        data: {
          status: OrderStatus.DELIVERED,
          deliveryDate: new Date(),
        },
        select: { id: true, status: true, orderNumber: true, enquiryId: true },
      });

      await tx.orderTracking.create({
        data: {
          orderId: order.id,
          status: OrderStatus.DELIVERED,
          note,
        },
      });

      return delivered;
    });

    return {
      success: true,
      id: updated.id,
      status: updated.status,
      note,
    };
  }
}
