import { BadRequestException, Injectable, NotFoundException, Optional } from "@nestjs/common";
import {
  computeAdminSupplierOverallScore,
  getConsolidatedSupplierRating,
  getConsolidatedSupplierRatings,
  KycStatus,
  maskEmail,
  maskGst,
  maskPhone,
  Role,
  shouldDeactivateProductsForKycStatus,
} from "@matsrc/db";
import { PrismaService } from "src/prisma/prisma.service";
import { AdminContextService } from "src/admin/admin-context.service";
import { AuditService } from "src/admin/audit/audit.service";
import { CreateAdminSupplierReviewDto } from "./dto/create-admin-supplier-review.dto";

function normalizeTags(tags?: string[]): string[] {
  if (!Array.isArray(tags)) return [];
  return Array.from(
    new Set(
      tags
        .map((t) => String(t).trim())
        .filter((t) => t.length > 0)
        .slice(0, 12)
    )
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;
const WON_ORDER_STATUSES = new Set(["PROCESSING", "DISPATCHED", "OUT_FOR_DELIVERY", "DELIVERED"]);
const IN_PROGRESS_ORDER_STATUSES = new Set(["PROCESSING", "DISPATCHED", "OUT_FOR_DELIVERY"]);

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function toNum(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const n = typeof value === "number" ? value : Number(String(value));
  return Number.isFinite(n) ? n : 0;
}

export type VendorPeriodMetrics = {
  periodStart: string | null;
  listingsCreated: number;
  rfqsReceived: number;
  quotesSubmitted: number;
  quoteResponseRate: number | null;
  ordersWon: number;
  ordersServed: number;
  ordersInProgress: number;
  ordersDeclined: number;
  fulfillmentRate: number | null;
  orderValueServed: number;
  totalPaidToSupplier: number;
  avgBuyerRating: number | null;
  buyerRatingCount: number;
  avgAdminRating: number | null;
  adminRatingCount: number;
  avgResponseMinutes: number | null;
};

export type VendorActivityListing = {
  id: string;
  name: string;
  category: string;
  brand: string | null;
  grade: string | null;
  unit: string;
  basePrice: number;
  stock: number;
  isActive: boolean;
  isOrderable: boolean;
  priceUpdatesCount: number;
  createdAt: string;
  updatedAt: string;
};

export type VendorActivityOrder = {
  id: string;
  enquiryId: string;
  orderNumber: string | null;
  status: string;
  paymentStatus: string;
  supplierOutcome:
    | "SERVED"
    | "IN_PROGRESS"
    | "PENDING_RFQ"
    | "QUOTED"
    | "DECLINED"
    | "NOT_SELECTED"
    | "CANCELLED";
  itemsCount: number;
  itemsSummary: string;
  quoteCount: number;
  latestQuotedAt: string | null;
  declineReason: string | null;
  supplierValue: number;
  purchaseOrder: { id: string; poNumber: string; status: string } | null;
  supplierInvoice: {
    id: string;
    status: string;
    supplierInvoiceNumber: string | null;
    supplierConfirmedTotalAmount: number | null;
    confirmedTotalAmount: number | null;
    paidAmount: number;
  } | null;
  buyerRating: {
    deliveryRating: number;
    qualityRating: number;
    overall: number;
  } | null;
  deliveryDate: string | null;
  createdAt: string;
};

export type VendorTimelineEvent = {
  id: string;
  type:
    | "VENDOR_JOINED"
    | "VENDOR_KYC_UPDATED"
    | "LISTING_CREATED"
    | "QUOTE_SUBMITTED"
    | "RFQ_DECLINED"
    | "PO_ISSUED"
    | "SUPPLIER_INVOICE_UPLOADED"
    | "SUPPLIER_INVOICE_CONFIRMED"
    | "SUPPLIER_PAYMENT_RECORDED"
    | "BUYER_RATING_RECEIVED"
    | "ADMIN_REVIEW_RECEIVED";
  title: string;
  detail: string | null;
  timestamp: string;
  orderId: string | null;
  supplierInvoiceId: string | null;
};

@Injectable()
export class VendorsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly adminContext: AdminContextService,
    @Optional() private readonly auditService?: AuditService
  ) {}

  async findAll() {
    const users = await this.prisma.user.findMany({
      where: { role: Role.SUPPLIER },
      include: {
        supplierProfile: true,
        kycDocuments: { orderBy: { createdAt: "desc" } },
      },
      orderBy: { updatedAt: "desc" },
    });

    const supplierIds = users
      .map((u) => u.supplierProfile?.id)
      .filter((id): id is string => Boolean(id));
    const ratingsBySupplier = await getConsolidatedSupplierRatings(this.prisma as any, supplierIds);

    const maskPii = process.env.ADMIN_PII_MASKING_ENFORCED === "true";
    return users.map((user) => ({
      id: user.id,
      supplierProfileId: user.supplierProfile?.id ?? null,
      name: user.name,
      email: maskPii ? maskEmail(user.email) : user.email,
      phone: maskPii ? maskPhone(user.phone) : user.phone,
      kycStatus: user.kycStatus,
      companyName: user.supplierProfile?.companyName || null,
      kycDocuments: user.kycDocuments.length,
      updatedAt: user.updatedAt,
      consolidatedRating: user.supplierProfile?.id
        ? (ratingsBySupplier.get(user.supplierProfile.id) ?? null)
        : null,
    }));
  }

  async findOne(id: string, actor?: { userId?: string; ip?: string | null; userAgent?: string | null }) {
    const user = await this.prisma.user.findFirst({
      where: {
        role: Role.SUPPLIER,
        OR: [{ id }, { supplierProfile: { id } }],
      },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        whatsappNumber: true,
        gstin: true,
        kycStatus: true,
        role: true,
        createdAt: true,
        updatedAt: true,
        supplierProfile: {
          select: {
            id: true,
            userId: true,
            companyName: true,
            bisLicenceNo: true,
            bisVerified: true,
            verifiedBadge: true,
            gstin: true,
            region: true,
            dispatchPincode: true,
            serviceAreaMode: true,
            serviceRadiusKm: true,
            defaultFreightPerKmPerMt: true,
            servesAllDistricts: true,
            dispatchDistrict: {
              select: {
                id: true,
                code: true,
                name: true,
                state: { select: { name: true } },
              },
            },
            serviceAreas: {
              where: { isActive: true },
              select: {
                id: true,
                districtId: true,
                freightPerKmPerMt: true,
                estimatedDeliveryDays: true,
                district: {
                  select: {
                    code: true,
                    name: true,
                    state: { select: { name: true } },
                  },
                },
              },
              orderBy: { district: { name: "asc" } },
            },
            createdAt: true,
            updatedAt: true,
          },
        },
        kycDocuments: {
          select: {
            id: true,
            type: true,
            fileUrl: true,
            verified: true,
            createdAt: true,
          },
          orderBy: { createdAt: "desc" },
        },
      },
    });

    if (!user) throw new NotFoundException("Vendor not found");

    const maskPii = process.env.ADMIN_PII_MASKING_ENFORCED === "true";
    const safeUser = maskPii
      ? {
          ...user,
          email: maskEmail(user.email),
          phone: maskPhone(user.phone),
          whatsappNumber: user.whatsappNumber ? maskPhone(user.whatsappNumber) : null,
          gstin: user.gstin ? maskGst(user.gstin) : null,
          supplierProfile: user.supplierProfile
            ? {
                ...user.supplierProfile,
                gstin: user.supplierProfile.gstin ? maskGst(user.supplierProfile.gstin) : null,
              }
            : null,
          piiMasked: true,
        }
      : user;

    await this.auditService?.recordAudit({
      actorId: actor?.userId ?? "system",
      action: "ADMIN_VENDOR_DETAIL_VIEWED",
      entityType: "User",
      entityId: user.id,
      ip: actor?.ip ?? null,
      userAgent: actor?.userAgent ?? null,
      metadata: { piiMasked: maskPii },
    });

    const supplierId = user.supplierProfile?.id;
    if (!supplierId) {
      return {
        ...safeUser,
        consolidatedRating: null,
        buyerRatings: [],
        adminReviews: [],
        recentOrders: [],
      };
    }

    const [consolidatedRating, buyerRatings, adminReviews, recentOrders] = await Promise.all([
      getConsolidatedSupplierRating(this.prisma as any, supplierId),
      this.prisma.supplierRating.findMany({
        where: { supplierId },
        select: {
          id: true,
          orderId: true,
          deliveryRating: true,
          qualityRating: true,
          comment: true,
          receiptFileName: true,
          createdAt: true,
          updatedAt: true,
          builder: { select: { id: true, name: true, legalName: true, email: true } },
          order: { select: { id: true, enquiryId: true, orderNumber: true } },
        },
        orderBy: { createdAt: "desc" },
      }),
      this.prisma.adminSupplierReview.findMany({
        where: { supplierId },
        select: {
          id: true,
          orderId: true,
          deliveryServiceRating: true,
          productQualityRating: true,
          serviceConvenienceRating: true,
          overallScore: true,
          tags: true,
          comment: true,
          createdAt: true,
          adminUser: { select: { id: true, name: true, email: true } },
          order: { select: { id: true, enquiryId: true, orderNumber: true } },
        },
        orderBy: { createdAt: "desc" },
      }),
      this.prisma.order.findMany({
        where: {
          OR: [{ selectedSupplierId: supplierId }, { items: { some: { supplierId } } }],
          status: { in: ["PROCESSING", "DISPATCHED", "DELIVERED"] },
        },
        select: {
          id: true,
          enquiryId: true,
          orderNumber: true,
          status: true,
          createdAt: true,
        },
        orderBy: { createdAt: "desc" },
        take: 25,
      }),
    ]);

    return {
      ...safeUser,
      consolidatedRating,
      buyerRatings: buyerRatings.map((r) => ({
        ...r,
        hasReceipt: Boolean(r.receiptFileName),
      })),
      adminReviews: adminReviews.map((r) => ({
        ...r,
        overallScore: Number(r.overallScore),
      })),
      recentOrders,
    };
  }

  async createReview(
    vendorId: string,
    dto: CreateAdminSupplierReviewDto,
    actor: { userId: string; email?: string | null; name?: string | null }
  ) {
    const vendor = await this.prisma.user.findFirst({
      where: {
        role: Role.SUPPLIER,
        OR: [{ id: vendorId }, { supplierProfile: { id: vendorId } }],
      },
      include: { supplierProfile: true },
    });

    if (!vendor) throw new NotFoundException("Vendor not found");
    if (!vendor.supplierProfile) {
      throw new BadRequestException("Supplier profile has not been initialized for this vendor");
    }

    const supplierId = vendor.supplierProfile.id;
    let linkedOrderId: string | null = null;
    if (dto.orderId && dto.orderId.trim()) {
      const order = await this.prisma.order.findFirst({
        where: {
          id: dto.orderId.trim(),
          OR: [{ selectedSupplierId: supplierId }, { items: { some: { supplierId } } }],
        },
        select: { id: true },
      });
      if (!order) {
        throw new BadRequestException("Selected order does not belong to this supplier");
      }
      linkedOrderId = order.id;
    }

    const admin = await this.adminContext.resolveAdminActor(actor);
    const overallScore = computeAdminSupplierOverallScore(dto);
    const tags = normalizeTags(dto.tags);

    const created = await this.prisma.adminSupplierReview.create({
      data: {
        supplierId,
        orderId: linkedOrderId,
        adminUserId: admin.id,
        deliveryServiceRating: dto.deliveryServiceRating,
        productQualityRating: dto.productQualityRating,
        serviceConvenienceRating: dto.serviceConvenienceRating,
        overallScore,
        tags,
        comment: dto.comment?.trim() || null,
      },
      include: {
        adminUser: { select: { id: true, name: true, email: true } },
        order: { select: { id: true, enquiryId: true, orderNumber: true } },
      },
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: admin.id,
        action: "ADMIN_SUPPLIER_REVIEW_CREATED",
        entityType: "AdminSupplierReview",
        entityId: created.id,
        metadata: {
          supplierId,
          orderId: linkedOrderId,
          overallScore,
        },
      },
    });

    const consolidatedRating = await getConsolidatedSupplierRating(this.prisma as any, supplierId);

    return {
      review: {
        ...created,
        overallScore: Number(created.overallScore),
      },
      consolidatedRating,
    };
  }

  async updateKyc(id: string, status: KycStatus, actorId: string, note?: string) {
    const vendor = await this.prisma.user.findFirst({ where: { id, role: Role.SUPPLIER } });
    if (!vendor) throw new NotFoundException("Vendor not found");

    const { updated, deactivatedCount } = await this.prisma.$transaction(async (tx) => {
      const updatedUser = await tx.user.update({
        where: { id },
        data: { kycStatus: status },
      });

      let deactivated = 0;
      if (shouldDeactivateProductsForKycStatus(status)) {
        const res = await tx.product.updateMany({
          where: { supplier: { userId: id }, isActive: true },
          data: { isActive: false },
        });
        deactivated = res.count;
      }

      await tx.auditLog.create({
        data: {
          actorId,
          action: "VENDOR_KYC_UPDATED",
          entityType: "User",
          entityId: id,
          metadata: { status, note: note || null, deactivatedProductsCount: deactivated },
        },
      });

      return { updated: updatedUser, deactivatedCount: deactivated };
    });

    return { id: updated.id, kycStatus: updated.kycStatus, deactivatedProductsCount: deactivatedCount };
  }

  async getActivity(id: string) {
    const vendor = await this.prisma.user.findFirst({
      where: {
        role: Role.SUPPLIER,
        OR: [{ id }, { supplierProfile: { id } }],
      },
      select: {
        id: true,
        name: true,
        kycStatus: true,
        createdAt: true,
        supplierProfile: {
          select: {
            id: true,
            companyName: true,
            region: true,
            createdAt: true,
          },
        },
      },
    });

    if (!vendor) throw new NotFoundException("Vendor not found");

    const now = new Date();
    const last30Cutoff = new Date(now.getTime() - 30 * DAY_MS);
    const last365Cutoff = new Date(now.getTime() - 365 * DAY_MS);

    const emptyMetrics = (periodStart: Date | null): VendorPeriodMetrics => ({
      periodStart: periodStart ? periodStart.toISOString() : null,
      listingsCreated: 0,
      rfqsReceived: 0,
      quotesSubmitted: 0,
      quoteResponseRate: null,
      ordersWon: 0,
      ordersServed: 0,
      ordersInProgress: 0,
      ordersDeclined: 0,
      fulfillmentRate: null,
      orderValueServed: 0,
      totalPaidToSupplier: 0,
      avgBuyerRating: null,
      buyerRatingCount: 0,
      avgAdminRating: null,
      adminRatingCount: 0,
      avgResponseMinutes: null,
    });

    const supplierProfile = vendor.supplierProfile;
    const supplierId = supplierProfile?.id;
    if (!supplierId || !supplierProfile) {
      return {
        vendorId: vendor.id,
        supplierProfileId: null,
        companyName: vendor.name,
        kycStatus: vendor.kycStatus,
        joinedAt: vendor.createdAt.toISOString(),
        asOf: now.toISOString(),
        performance: {
          last30Days: emptyMetrics(last30Cutoff),
          last365Days: emptyMetrics(last365Cutoff),
          inception: emptyMetrics(null),
        },
        listingsSummary: { total: 0, active: 0, inactive: 0 },
        listings: [] as VendorActivityListing[],
        ordersTotalCount: 0,
        orders: [] as VendorActivityOrder[],
        timeline: [
          {
            id: `joined-${vendor.id}`,
            type: "VENDOR_JOINED",
            title: "Vendor account created",
            detail: `Current status: ${vendor.kycStatus}`,
            timestamp: vendor.createdAt.toISOString(),
            orderId: null,
            supplierInvoiceId: null,
          },
        ] as VendorTimelineEvent[],
      };
    }

    const [
      products,
      orders,
      supplierPayments,
      buyerRatings,
      adminReviews,
      kycAuditLogs,
    ] = await Promise.all([
      this.prisma.product.findMany({
        where: { supplierId },
        select: {
          id: true,
          name: true,
          brand: true,
          grade: true,
          unit: true,
          basePrice: true,
          stock: true,
          isActive: true,
          isOrderable: true,
          createdAt: true,
          updatedAt: true,
          category: { select: { name: true } },
          brandRef: { select: { name: true } },
          gradeRef: { select: { name: true } },
          _count: { select: { priceSnapshots: true } },
        },
        orderBy: { createdAt: "desc" },
      }),
      this.prisma.order.findMany({
        where: {
          OR: [
            { selectedSupplierId: supplierId },
            { items: { some: { supplierId } } },
            { items: { some: { candidates: { some: { supplierId } } } } },
          ],
        },
        select: {
          id: true,
          enquiryId: true,
          orderNumber: true,
          status: true,
          paymentStatus: true,
          selectedSupplierId: true,
          deliveryDate: true,
          createdAt: true,
          items: {
            select: {
              id: true,
              supplierId: true,
              quantity: true,
              supplierUnitPrice: true,
              unitPrice: true,
              product: { select: { name: true, unit: true } },
              candidates: {
                where: { supplierId },
                select: { status: true, declineReason: true, respondedAt: true, createdAt: true },
              },
            },
          },
          supplierQuotes: {
            where: { supplierId },
            select: { id: true, lineItemId: true, createdAt: true },
            orderBy: { createdAt: "asc" },
          },
          purchaseOrders: {
            where: { supplierId },
            select: { id: true, poNumber: true, status: true, approvedAt: true, createdAt: true },
            orderBy: { version: "desc" },
            take: 1,
          },
          supplierInvoice: {
            select: {
              id: true,
              supplierId: true,
              status: true,
              supplierInvoiceNumber: true,
              supplierConfirmedTotalAmount: true,
              confirmedTotalAmount: true,
              uploadedAt: true,
              confirmedAt: true,
              payments: {
                select: { amount: true },
              },
            },
          },
        },
        orderBy: { createdAt: "desc" },
      }),
      this.prisma.supplierPayment.findMany({
        where: { supplierInvoice: { supplierId } },
        select: {
          id: true,
          supplierInvoiceId: true,
          amount: true,
          paymentMethod: true,
          paymentDate: true,
          createdAt: true,
          supplierInvoice: { select: { orderId: true, supplierInvoiceNumber: true } },
        },
        orderBy: { paymentDate: "desc" },
      }),
      this.prisma.supplierRating.findMany({
        where: { supplierId },
        select: {
          id: true,
          orderId: true,
          deliveryRating: true,
          qualityRating: true,
          createdAt: true,
          order: { select: { enquiryId: true, orderNumber: true } },
        },
        orderBy: { createdAt: "desc" },
      }),
      this.prisma.adminSupplierReview.findMany({
        where: { supplierId },
        select: {
          id: true,
          orderId: true,
          overallScore: true,
          createdAt: true,
          order: { select: { enquiryId: true, orderNumber: true } },
        },
        orderBy: { createdAt: "desc" },
      }),
      this.prisma.auditLog.findMany({
        where: {
          entityId: vendor.id,
          action: "VENDOR_KYC_UPDATED",
        },
        select: { id: true, metadata: true, createdAt: true },
        orderBy: { createdAt: "desc" },
        take: 20,
      }),
    ]);

    const mappedListings: VendorActivityListing[] = products.map((p) => ({
      id: p.id,
      name: p.name,
      category: p.category?.name ?? "Uncategorized",
      brand: p.brandRef?.name ?? p.brand ?? null,
      grade: p.gradeRef?.name ?? p.grade ?? null,
      unit: p.unit,
      basePrice: toNum(p.basePrice),
      stock: p.stock,
      isActive: p.isActive,
      isOrderable: p.isOrderable,
      priceUpdatesCount: p._count?.priceSnapshots ?? 0,
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
    }));

    type EnrichedOrder = VendorActivityOrder & {
      _orderDate: Date;
      _won: boolean;
      _declinedAt: Date | null;
      _firstQuoteAt: Date | null;
      _firstResponseAt: Date | null;
    };

    const buyerRatingByOrderId = new Map(
      buyerRatings.map((r) => [r.orderId, r])
    );

    const enrichedOrders: EnrichedOrder[] = orders.map((order) => {
      const assignedItems = order.items.filter((it) => it.supplierId === supplierId);
      const candidateItems = order.items.filter((it) => it.candidates.length > 0);
      const relevantItems = assignedItems.length > 0 ? assignedItems : candidateItems;

      const ownCandidates = order.items.flatMap((it) => it.candidates);
      const declinedCandidates = ownCandidates.filter((c) => c.status === "DECLINED");
      const declineReason = declinedCandidates.find((c) => c.declineReason)?.declineReason ?? null;
      const declinedAt =
        declinedCandidates
          .map((c) => c.respondedAt ?? c.createdAt)
          .sort((a, b) => a.getTime() - b.getTime())[0] ?? null;

      const quotes = order.supplierQuotes ?? [];
      const firstQuoteAt = quotes.length > 0 ? quotes[0].createdAt : null;
      const latestQuoteAt = quotes.length > 0 ? quotes[quotes.length - 1].createdAt : null;
      const firstCandidateRespondedAt =
        ownCandidates
          .map((c) => c.respondedAt)
          .filter((d): d is Date => Boolean(d))
          .sort((a, b) => a.getTime() - b.getTime())[0] ?? null;

      const candidateResponseTimes = [firstQuoteAt, firstCandidateRespondedAt].filter((d): d is Date =>
        Boolean(d)
      );
      const firstResponseAt =
        candidateResponseTimes.length > 0
          ? candidateResponseTimes.sort((a, b) => a.getTime() - b.getTime())[0]
          : null;

      const won =
        order.selectedSupplierId === supplierId ||
        (!order.selectedSupplierId && assignedItems.length > 0 && WON_ORDER_STATUSES.has(order.status));

      const ownInvoice =
        order.supplierInvoice && order.supplierInvoice.supplierId === supplierId
          ? order.supplierInvoice
          : null;
      const invoicePaidAmount = ownInvoice
        ? ownInvoice.payments.reduce((acc, p) => acc + toNum(p.amount), 0)
        : 0;

      const itemsSupplierValue = assignedItems.reduce((acc, it) => {
        const rate =
          it.supplierUnitPrice !== null && it.supplierUnitPrice !== undefined
            ? toNum(it.supplierUnitPrice)
            : 0;
        return acc + rate * it.quantity;
      }, 0);

      const supplierValue = ownInvoice
        ? toNum(ownInvoice.supplierConfirmedTotalAmount ?? ownInvoice.confirmedTotalAmount ?? itemsSupplierValue)
        : round2(itemsSupplierValue);

      let supplierOutcome: VendorActivityOrder["supplierOutcome"];
      if (won && order.status === "DELIVERED") {
        supplierOutcome = "SERVED";
      } else if (won && IN_PROGRESS_ORDER_STATUSES.has(order.status)) {
        supplierOutcome = "IN_PROGRESS";
      } else if (declinedCandidates.length > 0 && assignedItems.length === 0) {
        supplierOutcome = "DECLINED";
      } else if (order.selectedSupplierId && order.selectedSupplierId !== supplierId) {
        supplierOutcome = "NOT_SELECTED";
      } else if (order.status === "CANCELLED") {
        supplierOutcome = declinedCandidates.length > 0 ? "DECLINED" : "CANCELLED";
      } else if (quotes.length > 0) {
        supplierOutcome = "QUOTED";
      } else {
        supplierOutcome = "PENDING_RFQ";
      }

      const firstItem = relevantItems[0];
      const extraCount = relevantItems.length - 1;
      const itemsSummary = firstItem
        ? extraCount > 0
          ? `${firstItem.product.name} (+${extraCount} more)`
          : `${firstItem.product.name} (${firstItem.quantity} ${firstItem.product.unit})`
        : "—";

      const po = order.purchaseOrders[0] ?? null;
      const rating = buyerRatingByOrderId.get(order.id) ?? null;

      return {
        id: order.id,
        enquiryId: order.enquiryId ?? order.id,
        orderNumber: order.orderNumber ?? null,
        status: order.status,
        paymentStatus: order.paymentStatus,
        supplierOutcome,
        itemsCount: relevantItems.length,
        itemsSummary,
        quoteCount: quotes.length,
        latestQuotedAt: latestQuoteAt ? latestQuoteAt.toISOString() : null,
        declineReason,
        supplierValue: round2(supplierValue),
        purchaseOrder: po ? { id: po.id, poNumber: po.poNumber, status: po.status } : null,
        supplierInvoice: ownInvoice
          ? {
              id: ownInvoice.id,
              status: ownInvoice.status,
              supplierInvoiceNumber: ownInvoice.supplierInvoiceNumber,
              supplierConfirmedTotalAmount:
                ownInvoice.supplierConfirmedTotalAmount !== null
                  ? toNum(ownInvoice.supplierConfirmedTotalAmount)
                  : null,
              confirmedTotalAmount:
                ownInvoice.confirmedTotalAmount !== null
                  ? toNum(ownInvoice.confirmedTotalAmount)
                  : null,
              paidAmount: round2(invoicePaidAmount),
            }
          : null,
        buyerRating: rating
          ? {
              deliveryRating: rating.deliveryRating,
              qualityRating: rating.qualityRating,
              overall: round1((rating.deliveryRating + rating.qualityRating) / 2),
            }
          : null,
        deliveryDate: order.deliveryDate ? order.deliveryDate.toISOString() : null,
        createdAt: order.createdAt.toISOString(),
        _orderDate: order.createdAt,
        _won: won,
        _declinedAt: declinedAt,
        _firstQuoteAt: firstQuoteAt,
        _firstResponseAt: firstResponseAt,
      };
    });

    const computePeriod = (cutoff: Date | null): VendorPeriodMetrics => {
      const inRange = (d: Date) => !cutoff || d >= cutoff;

      const listingsCreated = products.filter((p) => inRange(p.createdAt)).length;
      const rfqOrders = enrichedOrders.filter((o) => inRange(o._orderDate));
      const rfqsReceived = rfqOrders.length;
      const quotedInWindow = enrichedOrders.filter((o) => o._firstQuoteAt && inRange(o._firstQuoteAt)).length;
      const respondedRfqsCount = rfqOrders.filter((o) => o._firstQuoteAt !== null).length;
      const quoteResponseRate =
        rfqsReceived > 0 ? round1((respondedRfqsCount / rfqsReceived) * 100) : null;

      const wonOrders = rfqOrders.filter((o) => o._won);
      const ordersWon = wonOrders.length;
      const servedOrders = wonOrders.filter((o) => o.status === "DELIVERED");
      const ordersServed = servedOrders.length;
      const ordersInProgress = wonOrders.filter((o) => IN_PROGRESS_ORDER_STATUSES.has(o.status)).length;
      const ordersDeclined = enrichedOrders.filter(
        (o) => o.supplierOutcome === "DECLINED" && o._declinedAt && inRange(o._declinedAt)
      ).length;
      const fulfillmentRate =
        ordersWon > 0 ? round1((ordersServed / ordersWon) * 100) : null;

      const orderValueServed = round2(
        servedOrders.reduce((acc, o) => acc + o.supplierValue, 0)
      );
      const totalPaidToSupplier = round2(
        supplierPayments
          .filter((p) => inRange(p.paymentDate ?? p.createdAt))
          .reduce((acc, p) => acc + toNum(p.amount), 0)
      );

      const windowBuyerRatings = buyerRatings.filter((r) => inRange(r.createdAt));
      const avgBuyerRating =
        windowBuyerRatings.length > 0
          ? round1(
              windowBuyerRatings.reduce((acc, r) => acc + (r.deliveryRating + r.qualityRating) / 2, 0) /
                windowBuyerRatings.length
            )
          : null;

      const windowAdminReviews = adminReviews.filter((r) => inRange(r.createdAt));
      const avgAdminRating =
        windowAdminReviews.length > 0
          ? round1(
              windowAdminReviews.reduce((acc, r) => acc + toNum(r.overallScore), 0) /
                windowAdminReviews.length
            )
          : null;

      const responseDurations = rfqOrders
        .filter((o) => o._firstResponseAt && o._firstResponseAt >= o._orderDate)
        .map((o) => (o._firstResponseAt!.getTime() - o._orderDate.getTime()) / 60_000);
      const avgResponseMinutes =
        responseDurations.length > 0
          ? round1(responseDurations.reduce((acc, m) => acc + m, 0) / responseDurations.length)
          : null;

      return {
        periodStart: cutoff ? cutoff.toISOString() : null,
        listingsCreated,
        rfqsReceived,
        quotesSubmitted: quotedInWindow,
        quoteResponseRate,
        ordersWon,
        ordersServed,
        ordersInProgress,
        ordersDeclined,
        fulfillmentRate,
        orderValueServed,
        totalPaidToSupplier,
        avgBuyerRating,
        buyerRatingCount: windowBuyerRatings.length,
        avgAdminRating,
        adminRatingCount: windowAdminReviews.length,
        avgResponseMinutes,
      };
    };

    const timeline: VendorTimelineEvent[] = [];
    timeline.push({
      id: `joined-${vendor.id}`,
      type: "VENDOR_JOINED",
      title: "Vendor account created",
      detail: supplierProfile.companyName,
      timestamp: vendor.createdAt.toISOString(),
      orderId: null,
      supplierInvoiceId: null,
    });

    for (const log of kycAuditLogs) {
      const meta = (log.metadata ?? {}) as Record<string, unknown>;
      const status = typeof meta.status === "string" ? meta.status : "updated";
      timeline.push({
        id: `kyc-${log.id}`,
        type: "VENDOR_KYC_UPDATED",
        title: `KYC status updated to ${status}`,
        detail: typeof meta.note === "string" && meta.note ? meta.note : null,
        timestamp: log.createdAt.toISOString(),
        orderId: null,
        supplierInvoiceId: null,
      });
    }

    for (const p of mappedListings) {
      timeline.push({
        id: `listing-${p.id}`,
        type: "LISTING_CREATED",
        title: `Listed ${p.name}`,
        detail: `${p.category} · ₹${p.basePrice.toLocaleString("en-IN")} / ${p.unit}${p.isActive ? "" : " (Inactive)"}`,
        timestamp: p.createdAt,
        orderId: null,
        supplierInvoiceId: null,
      });
    }

    for (const o of enrichedOrders) {
      const ref = o.orderNumber || o.enquiryId;
      if (o._firstQuoteAt) {
        timeline.push({
          id: `quote-${o.id}`,
          type: "QUOTE_SUBMITTED",
          title: `Submitted quotation for ${ref}`,
          detail: `${o.quoteCount} line quote(s) · ${o.itemsSummary}`,
          timestamp: o.latestQuotedAt ?? o._firstQuoteAt.toISOString(),
          orderId: o.id,
          supplierInvoiceId: null,
        });
      }
      if (o.supplierOutcome === "DECLINED" && o._declinedAt) {
        timeline.push({
          id: `decline-${o.id}`,
          type: "RFQ_DECLINED",
          title: `Declined RFQ ${ref}`,
          detail: o.declineReason ?? o.itemsSummary,
          timestamp: o._declinedAt.toISOString(),
          orderId: o.id,
          supplierInvoiceId: null,
        });
      }
      if (o.purchaseOrder) {
        const rawOrder = orders.find((row) => row.id === o.id);
        const poRow = rawOrder?.purchaseOrders?.[0];
        if (poRow) {
          timeline.push({
            id: `po-${poRow.id}`,
            type: "PO_ISSUED",
            title: `PO ${poRow.poNumber} (${poRow.status})`,
            detail: `Order ${ref}`,
            timestamp: (poRow.approvedAt ?? poRow.createdAt).toISOString(),
            orderId: o.id,
            supplierInvoiceId: null,
          });
        }
      }
      if (o.supplierInvoice) {
        const rawOrder = orders.find((row) => row.id === o.id);
        const siRow = rawOrder?.supplierInvoice;
        if (siRow) {
          timeline.push({
            id: `si-up-${siRow.id}`,
            type: "SUPPLIER_INVOICE_UPLOADED",
            title: `Uploaded invoice ${siRow.supplierInvoiceNumber ?? ""}`.trim(),
            detail: `Order ${ref} · Status: ${siRow.status}`,
            timestamp: siRow.uploadedAt.toISOString(),
            orderId: o.id,
            supplierInvoiceId: siRow.id,
          });
          if (siRow.confirmedAt) {
            timeline.push({
              id: `si-conf-${siRow.id}`,
              type: "SUPPLIER_INVOICE_CONFIRMED",
              title: `Invoice confirmed ${siRow.supplierInvoiceNumber ?? ""}`.trim(),
              detail: `Order ${ref}`,
              timestamp: siRow.confirmedAt.toISOString(),
              orderId: o.id,
              supplierInvoiceId: siRow.id,
            });
          }
        }
      }
    }

    for (const pay of supplierPayments) {
      timeline.push({
        id: `pay-${pay.id}`,
        type: "SUPPLIER_PAYMENT_RECORDED",
        title: `Paid ₹${toNum(pay.amount).toLocaleString("en-IN")} (${pay.paymentMethod})`,
        detail: pay.supplierInvoice?.supplierInvoiceNumber
          ? `Invoice ${pay.supplierInvoice.supplierInvoiceNumber}`
          : null,
        timestamp: (pay.paymentDate ?? pay.createdAt).toISOString(),
        orderId: pay.supplierInvoice?.orderId ?? null,
        supplierInvoiceId: pay.supplierInvoiceId,
      });
    }

    for (const r of buyerRatings) {
      timeline.push({
        id: `br-${r.id}`,
        type: "BUYER_RATING_RECEIVED",
        title: `Buyer rated ${round1((r.deliveryRating + r.qualityRating) / 2)}/5`,
        detail: `Order ${r.order?.orderNumber || r.order?.enquiryId || r.orderId}`,
        timestamp: r.createdAt.toISOString(),
        orderId: r.orderId,
        supplierInvoiceId: null,
      });
    }

    for (const ar of adminReviews) {
      timeline.push({
        id: `ar-${ar.id}`,
        type: "ADMIN_REVIEW_RECEIVED",
        title: `Admin rated ${toNum(ar.overallScore).toFixed(1)}/5`,
        detail: ar.order ? `Order ${ar.order.orderNumber || ar.order.enquiryId}` : null,
        timestamp: ar.createdAt.toISOString(),
        orderId: ar.orderId,
        supplierInvoiceId: null,
      });
    }

    timeline.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));

    const publicOrders: VendorActivityOrder[] = enrichedOrders.slice(0, 100).map(
      ({ _orderDate, _won, _declinedAt, _firstQuoteAt, _firstResponseAt, ...rest }) => rest
    );

    const activeListings = mappedListings.filter((l) => l.isActive).length;

    return {
      vendorId: vendor.id,
      supplierProfileId: supplierId,
      companyName: supplierProfile.companyName || vendor.name,
      kycStatus: vendor.kycStatus,
      joinedAt: vendor.createdAt.toISOString(),
      asOf: now.toISOString(),
      performance: {
        last30Days: computePeriod(last30Cutoff),
        last365Days: computePeriod(last365Cutoff),
        inception: computePeriod(null),
      },
      listingsSummary: {
        total: mappedListings.length,
        active: activeListings,
        inactive: mappedListings.length - activeListings,
      },
      listings: mappedListings,
      ordersTotalCount: enrichedOrders.length,
      orders: publicOrders,
      timeline: timeline.slice(0, 60),
    };
  }
}
