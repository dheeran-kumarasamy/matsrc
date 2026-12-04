import { BadRequestException, NotFoundException } from "@nestjs/common";
import { BuyerRiskTier } from "@matsrc/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BuyersService } from "./buyers.service";

const { mockGetBuyerBehaviorSummaries, mockGetBuyerBehaviorSummary } = vi.hoisted(() => ({
  mockGetBuyerBehaviorSummaries: vi.fn(),
  mockGetBuyerBehaviorSummary: vi.fn(),
}));

vi.mock("@matsrc/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@matsrc/db")>();
  return {
    ...actual,
    getBuyerBehaviorSummaries: mockGetBuyerBehaviorSummaries,
    getBuyerBehaviorSummary: mockGetBuyerBehaviorSummary,
  };
});

const SAMPLE_BEHAVIOR_SUMMARY = {
  reviews: {
    count: 2,
    avgPaymentPromptness: 4.5,
    avgOrderCommitment: 4.0,
    avgSiteCoordination: 4.5,
    avgDocumentationCompliance: 5.0,
    overallScore: 4.5,
    latestRiskTier: "PREFERRED",
    latestRecommendedCreditDays: 15,
    latestRecommendedTerms: "Net 15",
    latestTags: ["Prompt payer"],
  },
  telemetry: {
    totalOrders: 10,
    deliveredOrders: 9,
    cancelledOrders: 1,
    cancellationRate: 0.1,
    totalInvoices: 9,
    paidInvoices: 8,
    pendingInvoices: 1,
    totalBilledAmount: 500000,
    outstandingAmount: 45000,
    onTimePaymentRate: 0.88,
    avgDaysToPay: 11.4,
    disputesCount: 0,
  },
};

function buildService() {
  const prisma: any = {
    user: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    buyerBehaviorReview: {
      findMany: vi.fn(),
      create: vi.fn(),
    },
    order: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
    },
    auditLog: {
      create: vi.fn().mockResolvedValue({ id: "audit-1" }),
    },
  };

  const adminContext: any = {
    resolveAdminActor: vi.fn().mockResolvedValue({
      id: "admin-1",
      email: "ops@buildohub.in",
      name: "Ops Admin",
      role: "SUPER_ADMIN",
    }),
  };

  const service = new BuyersService(prisma, adminContext);
  return { service, prisma, adminContext };
}

describe("BuyersService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("findAll", () => {
    it("enriches buyers with behaviorSummary telemetry and review aggregates", async () => {
      const { service, prisma } = buildService();
      prisma.user.findMany.mockResolvedValue([
        {
          id: "buyer-1",
          name: "Metro Builders",
          legalName: "Metro Builders LLP",
          paymentDueDays: 15,
        },
        {
          id: "buyer-2",
          name: "New Contractor",
          legalName: null,
          paymentDueDays: 0,
        },
      ]);
      mockGetBuyerBehaviorSummaries.mockResolvedValue(
        new Map([["buyer-1", SAMPLE_BEHAVIOR_SUMMARY]])
      );

      const res = await service.findAll();

      expect(mockGetBuyerBehaviorSummaries).toHaveBeenCalledWith(prisma, ["buyer-1", "buyer-2"]);
      expect(res).toHaveLength(2);
      expect(res[0].behaviorSummary).toEqual(SAMPLE_BEHAVIOR_SUMMARY);
      expect(res[1].behaviorSummary).toBeNull();
    });
  });

  describe("findOne", () => {
    it("returns buyer profile, numeric creditLimit, behaviorSummary, reviews, and recentOrders", async () => {
      const { service, prisma } = buildService();
      prisma.user.findFirst.mockResolvedValue({
        id: "buyer-1",
        name: "Metro Builders",
        legalName: "Metro Builders LLP",
        paymentDueDays: 15,
        creditProfile: {
          bankGuaranteeEnabled: true,
          bankGuaranteeStatus: "ACTIVE",
          creditLimit: "250000",
        },
      });
      mockGetBuyerBehaviorSummary.mockResolvedValue(SAMPLE_BEHAVIOR_SUMMARY);
      prisma.buyerBehaviorReview.findMany.mockResolvedValue([
        {
          id: "rev-1",
          orderId: "ord-1",
          paymentPromptnessRating: 5,
          orderCommitmentRating: 4,
          siteCoordinationRating: 4,
          documentationComplianceRating: 5,
          overallScore: "4.5",
          riskTier: BuyerRiskTier.PREFERRED,
          recommendedCreditDays: 15,
          recommendedTerms: "Net 15",
          tags: ["Prompt payer"],
          notes: "Zero follow-up needed",
          createdAt: new Date("2026-12-01T10:00:00Z"),
          adminUser: { id: "admin-1", name: "Ops Admin", email: "ops@buildohub.in" },
          order: { id: "ord-1", enquiryId: "ENQ-1", orderNumber: "ORD-1" },
        },
      ]);
      prisma.order.findMany.mockResolvedValue([
        {
          id: "ord-1",
          enquiryId: "ENQ-1",
          orderNumber: "ORD-1",
          status: "DELIVERED",
          paymentStatus: "PAID",
          totalAmount: "100000",
          finalPayableAmount: "118000",
          createdAt: new Date("2026-12-01T10:00:00Z"),
        },
      ]);

      const res = await service.findOne("buyer-1");

      expect(res.buyer.creditProfile?.creditLimit).toBe(250000);
      expect(res.behaviorSummary).toEqual(SAMPLE_BEHAVIOR_SUMMARY);
      expect(res.reviews[0].overallScore).toBe(4.5);
      expect(res.recentOrders[0].totalAmount).toBe(118000);
    });

    it("throws NotFoundException when buyer is not found", async () => {
      const { service, prisma } = buildService();
      prisma.user.findFirst.mockResolvedValue(null);

      await expect(service.findOne("missing")).rejects.toThrow(NotFoundException);
    });
  });

  describe("createReview", () => {
    it("creates a buyer behavior review, writes an audit log, and refreshes behaviorSummary", async () => {
      const { service, prisma, adminContext } = buildService();
      prisma.user.findFirst.mockResolvedValue({ id: "buyer-1" });
      prisma.order.findFirst.mockResolvedValue({ id: "ord-1" });
      prisma.buyerBehaviorReview.create.mockResolvedValue({
        id: "rev-new",
        buyerId: "buyer-1",
        orderId: "ord-1",
        paymentPromptnessRating: 5,
        orderCommitmentRating: 4,
        siteCoordinationRating: 4,
        documentationComplianceRating: 5,
        overallScore: 4.5,
        riskTier: BuyerRiskTier.PREFERRED,
        recommendedCreditDays: 15,
        recommendedTerms: "Net 15",
        tags: ["Prompt payer", "Repeat buyer"],
        notes: "Cleared UTR same day",
      });
      mockGetBuyerBehaviorSummary.mockResolvedValue(SAMPLE_BEHAVIOR_SUMMARY);

      const res = await service.createReview(
        "buyer-1",
        {
          paymentPromptnessRating: 5,
          orderCommitmentRating: 4,
          siteCoordinationRating: 4,
          documentationComplianceRating: 5,
          riskTier: BuyerRiskTier.PREFERRED,
          recommendedCreditDays: 15,
          recommendedTerms: " Net 15 ",
          orderId: " ord-1 ",
          tags: [" Prompt payer ", "Prompt payer", "Repeat buyer"],
          notes: "  Cleared UTR same day  ",
        },
        { userId: "admin-1", email: "ops@buildohub.in", name: "Ops Admin" }
      );

      expect(adminContext.resolveAdminActor).toHaveBeenCalledTimes(1);
      expect(prisma.buyerBehaviorReview.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            buyerId: "buyer-1",
            orderId: "ord-1",
            adminUserId: "admin-1",
            riskTier: BuyerRiskTier.PREFERRED,
            recommendedCreditDays: 15,
            recommendedTerms: "Net 15",
            tags: ["Prompt payer", "Repeat buyer"],
            notes: "Cleared UTR same day",
          }),
        })
      );
      expect(prisma.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: "BUYER_BEHAVIOR_REVIEW_CREATED",
            entityId: "rev-new",
          }),
        })
      );
      expect(res.review.overallScore).toBe(4.5);
      expect(res.behaviorSummary).toEqual(SAMPLE_BEHAVIOR_SUMMARY);
    });

    it("rejects orderId belonging to a different buyer", async () => {
      const { service, prisma } = buildService();
      prisma.user.findFirst.mockResolvedValue({ id: "buyer-1" });
      prisma.order.findFirst.mockResolvedValue(null);

      await expect(
        service.createReview(
          "buyer-1",
          {
            paymentPromptnessRating: 3,
            orderCommitmentRating: 3,
            siteCoordinationRating: 3,
            documentationComplianceRating: 3,
            orderId: "other-buyers-order",
          },
          { userId: "admin-1" }
        )
      ).rejects.toThrow(BadRequestException);
    });
  });
});
