import { describe, expect, it, vi } from "vitest";
import {
  computeAdminSupplierOverallScore,
  computeBuyerBehaviorOverallScore,
  computeBuyerBehaviorSummary,
  computeConsolidatedSupplierRating,
  getBuyerBehaviorSummaries,
  getBuyerBehaviorSummary,
  getConsolidatedSupplierRating,
  getConsolidatedSupplierRatings,
} from "./ratings-summary";

describe("ratings-summary helpers", () => {
  it("computes stored overall scores for Admin supplier and buyer reviews", () => {
    expect(
      computeAdminSupplierOverallScore({
        deliveryServiceRating: 5,
        productQualityRating: 4,
        serviceConvenienceRating: 4,
      })
    ).toBe(4.33);

    expect(
      computeBuyerBehaviorOverallScore({
        paymentPromptnessRating: 5,
        orderCommitmentRating: 4,
        siteCoordinationRating: 4,
        documentationComplianceRating: 5,
      })
    ).toBe(4.5);
  });

  it("consolidates Buyer ratings and Admin reviews across dimensions cleanly", () => {
    const consolidated = computeConsolidatedSupplierRating({
      buyerRatings: [
        { deliveryRating: 5, qualityRating: 5 },
        { deliveryRating: 3, qualityRating: 5 },
      ],
      adminReviews: [
        {
          deliveryServiceRating: 4,
          productQualityRating: 5,
          serviceConvenienceRating: 4,
        },
      ],
    });

    expect(consolidated).toEqual({
      avgDeliveryRating: 4,
      avgQualityRating: 5,
      avgServiceConvenienceRating: 4,
      overallRating: 4.4,
      totalRatings: 3,
      insufficientData: true,
      buyer: {
        avgDeliveryRating: 4,
        avgQualityRating: 5,
        overallRating: 4.5,
        count: 2,
      },
      admin: {
        avgDeliveryRating: 4,
        avgQualityRating: 5,
        avgServiceConvenienceRating: 4,
        overallRating: 4.3,
        count: 1,
      },
    });
  });

  it("marks insufficientData false once combined totalRatings reaches 5", () => {
    const consolidated = computeConsolidatedSupplierRating({
      buyerRatings: [
        { deliveryRating: 5, qualityRating: 5 },
        { deliveryRating: 4, qualityRating: 5 },
        { deliveryRating: 5, qualityRating: 4 },
      ],
      adminReviews: [
        { deliveryServiceRating: 5, productQualityRating: 5, serviceConvenienceRating: 5 },
        { deliveryServiceRating: 4, productQualityRating: 5, serviceConvenienceRating: 4 },
      ],
    });

    expect(consolidated.totalRatings).toBe(5);
    expect(consolidated.insufficientData).toBe(false);
  });

  it("batch-fetches consolidated supplier ratings and returns empty baseline for unrated supplier", async () => {
    const tx = {
      supplierRating: {
        findMany: vi.fn().mockResolvedValue([
          { supplierId: "sup-1", deliveryRating: 5, qualityRating: 4 },
        ]),
      },
      adminSupplierReview: {
        findMany: vi.fn().mockResolvedValue([
          {
            supplierId: "sup-1",
            deliveryServiceRating: 4,
            productQualityRating: 5,
            serviceConvenienceRating: 5,
          },
        ]),
      },
    };

    const map = await getConsolidatedSupplierRatings(tx, ["sup-1", "sup-unrated"]);
    expect(map.get("sup-1")?.totalRatings).toBe(2);
    expect(map.get("sup-1")?.avgServiceConvenienceRating).toBe(5);
    expect(map.get("sup-unrated")?.totalRatings).toBe(0);
    expect(map.get("sup-unrated")?.overallRating).toBeNull();

    const single = await getConsolidatedSupplierRating(tx, "sup-1");
    expect(single.totalRatings).toBe(2);
  });

  it("computes buyer behavior repository summary with review averages and live payment/order telemetry", async () => {
    const summary = computeBuyerBehaviorSummary({
      reviews: [
        {
          paymentPromptnessRating: 3,
          orderCommitmentRating: 4,
          siteCoordinationRating: 4,
          documentationComplianceRating: 5,
          riskTier: "WATCHLIST",
          recommendedCreditDays: 7,
          recommendedTerms: "NET_7",
          tags: ["FOLLOW_UP_NEEDED"],
          createdAt: new Date("2026-12-01T10:00:00Z"),
        },
        {
          paymentPromptnessRating: 5,
          orderCommitmentRating: 5,
          siteCoordinationRating: 5,
          documentationComplianceRating: 5,
          riskTier: "PREFERRED",
          recommendedCreditDays: 15,
          recommendedTerms: "NET_15",
          tags: ["PROMPT_PAYER"],
          createdAt: new Date("2026-12-03T10:00:00Z"),
        },
      ],
      orders: [
        { status: "DELIVERED" },
        { status: "DELIVERED" },
        { status: "CANCELLED" },
        { status: "PROCESSING" },
      ],
      invoices: [
        {
          status: "GENERATED",
          paymentStatus: "PAID",
          totalAmount: "100000",
          amountDue: "0",
          paymentDueDays: 15,
          paymentDueDate: new Date("2026-11-20T23:59:59Z"),
          invoiceDate: new Date("2026-11-05T10:00:00Z"),
          updatedAt: new Date("2026-11-10T10:00:00Z"),
        },
        {
          status: "GENERATED",
          paymentStatus: "PAID",
          totalAmount: "50000",
          amountDue: "0",
          paymentDueDays: 7,
          paymentDueDate: new Date("2026-11-15T23:59:59Z"),
          invoiceDate: new Date("2026-11-08T10:00:00Z"),
          updatedAt: new Date("2026-11-20T10:00:00Z"),
        },
        {
          status: "GENERATED",
          paymentStatus: "PENDING",
          totalAmount: "25000",
          amountDue: "25000",
          paymentDueDays: 7,
          paymentDueDate: new Date("2026-12-10T23:59:59Z"),
          invoiceDate: new Date("2026-12-03T10:00:00Z"),
          updatedAt: new Date("2026-12-03T10:00:00Z"),
        },
        {
          status: "CANCELLED",
          paymentStatus: "PENDING",
          totalAmount: "99999",
          amountDue: "99999",
          paymentDueDays: 0,
          paymentDueDate: null,
          invoiceDate: new Date("2026-11-01T10:00:00Z"),
          updatedAt: new Date("2026-11-01T10:00:00Z"),
        },
      ],
      disputesCount: 1,
    });

    expect(summary.reviews).toEqual({
      count: 2,
      avgPaymentPromptness: 4,
      avgOrderCommitment: 4.5,
      avgSiteCoordination: 4.5,
      avgDocumentationCompliance: 5,
      overallScore: 4.5,
      latestRiskTier: "PREFERRED",
      latestRecommendedCreditDays: 15,
      latestRecommendedTerms: "NET_15",
      latestTags: ["PROMPT_PAYER"],
    });

    expect(summary.telemetry).toEqual({
      totalOrders: 4,
      deliveredOrders: 2,
      cancelledOrders: 1,
      cancellationRate: 25,
      totalInvoices: 3,
      paidInvoices: 2,
      pendingInvoices: 1,
      totalBilledAmount: 175000,
      outstandingAmount: 25000,
      onTimePaymentRate: 50,
      avgDaysToPay: 8.5,
      disputesCount: 1,
    });

    const tx = {
      buyerBehaviorReview: { findMany: vi.fn().mockResolvedValue([]) },
      order: { findMany: vi.fn().mockResolvedValue([]) },
      invoice: { findMany: vi.fn().mockResolvedValue([]) },
      dispute: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const batch = await getBuyerBehaviorSummaries(tx, ["buyer-1"]);
    expect(batch.get("buyer-1")?.reviews.count).toBe(0);
    const single = await getBuyerBehaviorSummary(tx, "buyer-1");
    expect(single.telemetry.totalOrders).toBe(0);
  });
});
