import { BadRequestException, Injectable, NotFoundException, Optional } from "@nestjs/common";
import {
  BuyerRiskTier,
  computeBuyerBehaviorOverallScore,
  getBuyerBehaviorSummaries,
  getBuyerBehaviorSummary,
  maskEmail,
  maskGst,
  maskPhone,
  Role,
} from "@matsrc/db";
import { PrismaService } from "src/prisma/prisma.service";
import { AdminContextService } from "src/admin/admin-context.service";
import { AuditService } from "src/admin/audit/audit.service";
import { CreateBuyerBehaviorReviewDto } from "./dto/create-buyer-behavior-review.dto";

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

@Injectable()
export class BuyersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly adminContext: AdminContextService,
    @Optional() private readonly auditService?: AuditService
  ) {}

  async findAll() {
    const buyers = await this.prisma.user.findMany({
      where: { role: Role.BUILDER },
      select: {
        id: true,
        name: true,
        legalName: true,
        tradeName: true,
        email: true,
        phone: true,
        gstin: true,
        billingAddress: true,
        billingCity: true,
        billingState: true,
        billingPincode: true,
        paymentDueDays: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: { createdAt: "desc" },
    });

    const behaviorByBuyer = await getBuyerBehaviorSummaries(
      this.prisma as any,
      buyers.map((b) => b.id)
    );

    const maskPii = process.env.ADMIN_PII_MASKING_ENFORCED === "true";
    return buyers.map((buyer) => ({
      ...buyer,
      email: maskPii ? maskEmail(buyer.email) : buyer.email,
      phone: maskPii ? maskPhone(buyer.phone) : buyer.phone,
      gstin: maskPii && buyer.gstin ? maskGst(buyer.gstin) : buyer.gstin,
      behaviorSummary: behaviorByBuyer.get(buyer.id) ?? null,
    }));
  }

  async findOne(id: string, actor?: { userId?: string; ip?: string | null; userAgent?: string | null }) {
    const buyer = await this.prisma.user.findFirst({
      where: { id, role: Role.BUILDER },
      select: {
        id: true,
        name: true,
        legalName: true,
        tradeName: true,
        email: true,
        phone: true,
        kycStatus: true,
        gstin: true,
        billingAddress: true,
        billingCity: true,
        billingState: true,
        billingPincode: true,
        paymentDueDays: true,
        createdAt: true,
        updatedAt: true,
        creditProfile: {
          select: {
            bankGuaranteeEnabled: true,
            bankGuaranteeStatus: true,
            creditLimit: true,
          },
        },
      },
    });

    if (!buyer) {
      throw new NotFoundException("Buyer not found");
    }

    const [behaviorSummary, reviews, recentOrders] = await Promise.all([
      getBuyerBehaviorSummary(this.prisma as any, buyer.id),
      this.prisma.buyerBehaviorReview.findMany({
        where: { buyerId: buyer.id },
        select: {
          id: true,
          orderId: true,
          paymentPromptnessRating: true,
          orderCommitmentRating: true,
          siteCoordinationRating: true,
          documentationComplianceRating: true,
          overallScore: true,
          riskTier: true,
          recommendedCreditDays: true,
          recommendedTerms: true,
          tags: true,
          notes: true,
          createdAt: true,
          adminUser: { select: { id: true, name: true, email: true } },
          order: { select: { id: true, enquiryId: true, orderNumber: true } },
        },
        orderBy: { createdAt: "desc" },
      }),
      this.prisma.order.findMany({
        where: { userId: buyer.id },
        select: {
          id: true,
          enquiryId: true,
          orderNumber: true,
          status: true,
          paymentStatus: true,
          totalAmount: true,
          finalPayableAmount: true,
          createdAt: true,
        },
        orderBy: { createdAt: "desc" },
        take: 25,
      }),
    ]);

    const maskPii = process.env.ADMIN_PII_MASKING_ENFORCED === "true";
    await this.auditService?.recordAudit({
      actorId: actor?.userId ?? "system",
      action: "ADMIN_BUYER_DETAIL_VIEWED",
      entityType: "User",
      entityId: buyer.id,
      ip: actor?.ip ?? null,
      userAgent: actor?.userAgent ?? null,
      metadata: { piiMasked: maskPii },
    });

    return {
      buyer: {
        ...buyer,
        email: maskPii ? maskEmail(buyer.email) : buyer.email,
        phone: maskPii ? maskPhone(buyer.phone) : buyer.phone,
        gstin: maskPii && buyer.gstin ? maskGst(buyer.gstin) : buyer.gstin,
        piiMasked: maskPii,
        creditProfile: buyer.creditProfile
          ? {
              ...buyer.creditProfile,
              creditLimit:
                buyer.creditProfile.creditLimit !== null && buyer.creditProfile.creditLimit !== undefined
                  ? Number(buyer.creditProfile.creditLimit)
                  : null,
            }
          : null,
      },
      behaviorSummary,
      reviews: reviews.map((r) => ({
        ...r,
        overallScore: Number(r.overallScore),
      })),
      recentOrders: recentOrders.map((o) => ({
        ...o,
        totalAmount: Number(o.finalPayableAmount ?? o.totalAmount),
      })),
    };
  }

  async createReview(
    buyerId: string,
    dto: CreateBuyerBehaviorReviewDto,
    actor: { userId: string; email?: string | null; name?: string | null }
  ) {
    const buyer = await this.prisma.user.findFirst({
      where: { id: buyerId, role: Role.BUILDER },
      select: { id: true },
    });

    if (!buyer) {
      throw new NotFoundException("Buyer not found");
    }

    let linkedOrderId: string | null = null;
    if (dto.orderId && dto.orderId.trim()) {
      const order = await this.prisma.order.findFirst({
        where: { id: dto.orderId.trim(), userId: buyerId },
        select: { id: true },
      });
      if (!order) {
        throw new BadRequestException("Selected order does not belong to this buyer");
      }
      linkedOrderId = order.id;
    }

    const admin = await this.adminContext.resolveAdminActor(actor);
    const overallScore = computeBuyerBehaviorOverallScore(dto);
    const tags = normalizeTags(dto.tags);

    const created = await this.prisma.buyerBehaviorReview.create({
      data: {
        buyerId,
        orderId: linkedOrderId,
        adminUserId: admin.id,
        paymentPromptnessRating: dto.paymentPromptnessRating,
        orderCommitmentRating: dto.orderCommitmentRating,
        siteCoordinationRating: dto.siteCoordinationRating,
        documentationComplianceRating: dto.documentationComplianceRating,
        overallScore,
        riskTier: dto.riskTier ?? BuyerRiskTier.STANDARD,
        recommendedCreditDays: dto.recommendedCreditDays ?? null,
        recommendedTerms: dto.recommendedTerms?.trim() || null,
        tags,
        notes: dto.notes?.trim() || null,
      },
      include: {
        adminUser: { select: { id: true, name: true, email: true } },
        order: { select: { id: true, enquiryId: true, orderNumber: true } },
      },
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: admin.id,
        action: "BUYER_BEHAVIOR_REVIEW_CREATED",
        entityType: "BuyerBehaviorReview",
        entityId: created.id,
        metadata: {
          buyerId,
          orderId: linkedOrderId,
          overallScore,
          riskTier: created.riskTier,
        },
      },
    });

    const behaviorSummary = await getBuyerBehaviorSummary(this.prisma as any, buyerId);

    return {
      review: {
        ...created,
        overallScore: Number(created.overallScore),
      },
      behaviorSummary,
    };
  }

  async updateCreditTerms(
    id: string,
    paymentDueDays: number,
    actor?: { userId?: string; ip?: string | null; userAgent?: string | null }
  ) {
    const buyer = await this.prisma.user.findFirst({
      where: { id, role: Role.BUILDER },
      select: { id: true, paymentDueDays: true },
    });

    if (!buyer) {
      throw new NotFoundException("Buyer not found");
    }

    const nextDueDays = Math.max(0, paymentDueDays);
    const updated = await this.prisma.user.update({
      where: { id },
      data: { paymentDueDays: nextDueDays },
      select: {
        id: true,
        name: true,
        paymentDueDays: true,
      },
    });

    await this.auditService?.recordAudit({
      actorId: actor?.userId ?? "system",
      action: "ADMIN_BUYER_CREDIT_TERMS_UPDATED",
      entityType: "User",
      entityId: id,
      beforeState: { paymentDueDays: buyer.paymentDueDays },
      afterState: { paymentDueDays: updated.paymentDueDays },
      ip: actor?.ip ?? null,
      userAgent: actor?.userAgent ?? null,
    });

    return updated;
  }
}

