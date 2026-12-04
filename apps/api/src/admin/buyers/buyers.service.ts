import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import {
  BuyerRiskTier,
  computeBuyerBehaviorOverallScore,
  getBuyerBehaviorSummaries,
  getBuyerBehaviorSummary,
  Role,
} from "@matsrc/db";
import { PrismaService } from "src/prisma/prisma.service";
import { AdminContextService } from "src/admin/admin-context.service";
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
    private readonly adminContext: AdminContextService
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

    return buyers.map((buyer) => ({
      ...buyer,
      behaviorSummary: behaviorByBuyer.get(buyer.id) ?? null,
    }));
  }

  async findOne(id: string) {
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

    return {
      buyer: {
        ...buyer,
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

  async updateCreditTerms(id: string, paymentDueDays: number) {
    const buyer = await this.prisma.user.findFirst({
      where: { id, role: Role.BUILDER },
    });

    if (!buyer) {
      throw new NotFoundException("Buyer not found");
    }

    const updated = await this.prisma.user.update({
      where: { id },
      data: { paymentDueDays: Math.max(0, paymentDueDays) },
      select: {
        id: true,
        name: true,
        paymentDueDays: true,
      },
    });

    return updated;
  }
}

