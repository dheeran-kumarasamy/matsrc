// packages/db/lib/ratings-summary.ts
//
// Shared, framework-agnostic consolidation helpers for:
//   1. Consolidated Supplier Ratings (combining Buyer `SupplierRating` rows and
//      Admin `AdminSupplierReview` rows across delivery, quality, and service convenience).
//   2. Buyer / Contractor Behavior & Track-Record Summaries (combining manual
//      Admin `BuyerBehaviorReview` scores with objective Order/Invoice/Dispute telemetry).
//
// Uses minimal structural Prisma client types (same convention as
// markup-calculation.ts and order-confirmation-snapshot.ts) so apps/api,
// apps/web, apps/admin, and apps/supplier can call these identically without
// introducing app-layer dependencies or duplicating aggregation math.

export type BuyerRiskTierValue = "PREFERRED" | "STANDARD" | "WATCHLIST" | "HIGH_RISK";

export type BuyerRatingRow = {
  supplierId?: string;
  deliveryRating: number;
  qualityRating: number;
};

export type AdminSupplierReviewRow = {
  supplierId?: string;
  deliveryServiceRating: number;
  productQualityRating: number;
  serviceConvenienceRating: number;
};

export type ConsolidatedSupplierRating = {
  avgDeliveryRating: number | null;
  avgQualityRating: number | null;
  avgServiceConvenienceRating: number | null;
  overallRating: number | null;
  totalRatings: number;
  insufficientData: boolean;
  buyer: {
    avgDeliveryRating: number | null;
    avgQualityRating: number | null;
    overallRating: number | null;
    count: number;
  };
  admin: {
    avgDeliveryRating: number | null;
    avgQualityRating: number | null;
    avgServiceConvenienceRating: number | null;
    overallRating: number | null;
    count: number;
  };
};

export type BuyerBehaviorReviewRow = {
  buyerId?: string;
  paymentPromptnessRating: number;
  orderCommitmentRating: number;
  siteCoordinationRating: number;
  documentationComplianceRating: number;
  riskTier: BuyerRiskTierValue | string;
  recommendedCreditDays: number | null;
  recommendedTerms: string | null;
  tags?: string[] | null;
  createdAt: Date | string;
};

export type BuyerOrderTelemetryRow = {
  userId?: string;
  status: string;
  paymentStatus?: string;
};

export type BuyerInvoiceTelemetryRow = {
  builderId?: string;
  status: string;
  paymentStatus: string;
  totalAmount: unknown;
  amountDue?: unknown;
  paymentDueDays?: number | null;
  paymentDueDate?: Date | string | null;
  invoiceDate: Date | string;
  updatedAt: Date | string;
};

export type BuyerDisputeTelemetryRow = {
  userId?: string;
};

export type BuyerBehaviorSummary = {
  reviews: {
    count: number;
    avgPaymentPromptness: number | null;
    avgOrderCommitment: number | null;
    avgSiteCoordination: number | null;
    avgDocumentationCompliance: number | null;
    overallScore: number | null;
    latestRiskTier: BuyerRiskTierValue | null;
    latestRecommendedCreditDays: number | null;
    latestRecommendedTerms: string | null;
    latestTags: string[];
  };
  telemetry: {
    totalOrders: number;
    deliveredOrders: number;
    cancelledOrders: number;
    cancellationRate: number;
    totalInvoices: number;
    paidInvoices: number;
    pendingInvoices: number;
    totalBilledAmount: number;
    outstandingAmount: number;
    onTimePaymentRate: number | null;
    avgDaysToPay: number | null;
    disputesCount: number;
  };
};

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function roundTo(value: number, decimals = 1): number {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function averageOrNull(values: number[], decimals = 1): number | null {
  if (values.length === 0) return null;
  const total = values.reduce((sum, n) => sum + n, 0);
  return roundTo(total / values.length, decimals);
}

function toTimestamp(value: Date | string | null | undefined): number {
  if (!value) return 0;
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

function toFiniteNumber(value: unknown, fallback = 0): number {
  if (value === null || value === undefined) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Computes the stored 2-decimal `overallScore` for an `AdminSupplierReview`.
 */
export function computeAdminSupplierOverallScore(scores: {
  deliveryServiceRating: number;
  productQualityRating: number;
  serviceConvenienceRating: number;
}): number {
  return roundTo(
    (scores.deliveryServiceRating + scores.productQualityRating + scores.serviceConvenienceRating) / 3,
    2
  );
}

/**
 * Computes the stored 2-decimal `overallScore` for a `BuyerBehaviorReview`.
 */
export function computeBuyerBehaviorOverallScore(scores: {
  paymentPromptnessRating: number;
  orderCommitmentRating: number;
  siteCoordinationRating: number;
  documentationComplianceRating: number;
}): number {
  return roundTo(
    (scores.paymentPromptnessRating +
      scores.orderCommitmentRating +
      scores.siteCoordinationRating +
      scores.documentationComplianceRating) /
      4,
    2
  );
}

/**
 * Consolidates Buyer `SupplierRating` and Admin `AdminSupplierReview` rows
 * into unified averages while keeping Buyer and Admin sub-breakdowns visible.
 */
export function computeConsolidatedSupplierRating(input: {
  buyerRatings: BuyerRatingRow[];
  adminReviews: AdminSupplierReviewRow[];
}): ConsolidatedSupplierRating {
  const { buyerRatings, adminReviews } = input;

  const buyerDelivery = buyerRatings.map((r) => r.deliveryRating);
  const buyerQuality = buyerRatings.map((r) => r.qualityRating);
  const buyerPerSubmissionMeans = buyerRatings.map((r) => (r.deliveryRating + r.qualityRating) / 2);

  const adminDelivery = adminReviews.map((r) => r.deliveryServiceRating);
  const adminQuality = adminReviews.map((r) => r.productQualityRating);
  const adminConvenience = adminReviews.map((r) => r.serviceConvenienceRating);
  const adminPerSubmissionMeans = adminReviews.map(
    (r) => (r.deliveryServiceRating + r.productQualityRating + r.serviceConvenienceRating) / 3
  );

  const totalRatings = buyerRatings.length + adminReviews.length;

  return {
    avgDeliveryRating: averageOrNull([...buyerDelivery, ...adminDelivery], 1),
    avgQualityRating: averageOrNull([...buyerQuality, ...adminQuality], 1),
    avgServiceConvenienceRating: averageOrNull(adminConvenience, 1),
    overallRating: averageOrNull([...buyerPerSubmissionMeans, ...adminPerSubmissionMeans], 1),
    totalRatings,
    insufficientData: totalRatings < 5,
    buyer: {
      avgDeliveryRating: averageOrNull(buyerDelivery, 1),
      avgQualityRating: averageOrNull(buyerQuality, 1),
      overallRating: averageOrNull(buyerPerSubmissionMeans, 1),
      count: buyerRatings.length,
    },
    admin: {
      avgDeliveryRating: averageOrNull(adminDelivery, 1),
      avgQualityRating: averageOrNull(adminQuality, 1),
      avgServiceConvenienceRating: averageOrNull(adminConvenience, 1),
      overallRating: averageOrNull(adminPerSubmissionMeans, 1),
      count: adminReviews.length,
    },
  };
}

/**
 * Computes a Buyer/Contractor track-record summary combining manual Admin
 * `BuyerBehaviorReview` scores with objective Order/Invoice/Dispute telemetry.
 */
export function computeBuyerBehaviorSummary(input: {
  reviews: BuyerBehaviorReviewRow[];
  orders: BuyerOrderTelemetryRow[];
  invoices: BuyerInvoiceTelemetryRow[];
  disputesCount: number;
}): BuyerBehaviorSummary {
  const sortedReviews = [...input.reviews].sort((a, b) => toTimestamp(b.createdAt) - toTimestamp(a.createdAt));
  const latest = sortedReviews[0] ?? null;

  const paymentPromptness = sortedReviews.map((r) => r.paymentPromptnessRating);
  const orderCommitment = sortedReviews.map((r) => r.orderCommitmentRating);
  const siteCoordination = sortedReviews.map((r) => r.siteCoordinationRating);
  const docCompliance = sortedReviews.map((r) => r.documentationComplianceRating);
  const reviewMeans = sortedReviews.map(
    (r) =>
      (r.paymentPromptnessRating +
        r.orderCommitmentRating +
        r.siteCoordinationRating +
        r.documentationComplianceRating) /
      4
  );

  const totalOrders = input.orders.length;
  const deliveredOrders = input.orders.filter((o) => o.status === "DELIVERED").length;
  const cancelledOrders = input.orders.filter((o) => o.status === "CANCELLED").length;
  const cancellationRate = totalOrders > 0 ? roundTo((cancelledOrders / totalOrders) * 100, 1) : 0;

  const activeInvoices = input.invoices.filter((inv) => inv.status !== "CANCELLED");
  const paidInvoicesList = activeInvoices.filter((inv) => inv.paymentStatus === "PAID");
  const pendingInvoicesList = activeInvoices.filter((inv) => inv.paymentStatus !== "PAID");

  const totalBilledAmount = roundTo(
    activeInvoices.reduce((sum, inv) => sum + toFiniteNumber(inv.totalAmount), 0),
    2
  );
  const outstandingAmount = roundTo(
    pendingInvoicesList.reduce(
      (sum, inv) => sum + toFiniteNumber(inv.amountDue ?? inv.totalAmount),
      0
    ),
    2
  );

  const daysToPayValues: number[] = [];
  let paidWithDueDateCount = 0;
  let paidOnTimeCount = 0;

  for (const inv of paidInvoicesList) {
    const issuedMs = toTimestamp(inv.invoiceDate);
    const settledMs = toTimestamp(inv.updatedAt);
    if (issuedMs > 0 && settledMs >= issuedMs) {
      daysToPayValues.push((settledMs - issuedMs) / MS_PER_DAY);
    } else if (issuedMs > 0 && settledMs > 0) {
      daysToPayValues.push(0);
    }

    const explicitDueMs = toTimestamp(inv.paymentDueDate);
    const dueDays = toFiniteNumber(inv.paymentDueDays, 0);
    const effectiveDueMs = explicitDueMs > 0 ? explicitDueMs : issuedMs > 0 ? issuedMs + dueDays * MS_PER_DAY : 0;
    if (effectiveDueMs > 0 && settledMs > 0) {
      paidWithDueDateCount++;
      if (settledMs <= effectiveDueMs) {
        paidOnTimeCount++;
      }
    }
  }

  return {
    reviews: {
      count: sortedReviews.length,
      avgPaymentPromptness: averageOrNull(paymentPromptness, 1),
      avgOrderCommitment: averageOrNull(orderCommitment, 1),
      avgSiteCoordination: averageOrNull(siteCoordination, 1),
      avgDocumentationCompliance: averageOrNull(docCompliance, 1),
      overallScore: averageOrNull(reviewMeans, 1),
      latestRiskTier: (latest?.riskTier as BuyerRiskTierValue | undefined) ?? null,
      latestRecommendedCreditDays: latest?.recommendedCreditDays ?? null,
      latestRecommendedTerms: latest?.recommendedTerms ?? null,
      latestTags: Array.isArray(latest?.tags) ? latest.tags : [],
    },
    telemetry: {
      totalOrders,
      deliveredOrders,
      cancelledOrders,
      cancellationRate,
      totalInvoices: activeInvoices.length,
      paidInvoices: paidInvoicesList.length,
      pendingInvoices: pendingInvoicesList.length,
      totalBilledAmount,
      outstandingAmount,
      onTimePaymentRate:
        paidWithDueDateCount > 0 ? roundTo((paidOnTimeCount / paidWithDueDateCount) * 100, 1) : null,
      avgDaysToPay: averageOrNull(daysToPayValues, 1),
      disputesCount: input.disputesCount,
    },
  };
}

export type RatingsSummaryTxClient = {
  supplierRating: {
    findMany: (args: any) => Promise<BuyerRatingRow[]>;
  };
  adminSupplierReview: {
    findMany: (args: any) => Promise<AdminSupplierReviewRow[]>;
  };
};

/**
 * Batch-fetches and consolidates ratings for a list of `supplierId`s in 2 queries.
 */
export async function getConsolidatedSupplierRatings(
  tx: RatingsSummaryTxClient,
  supplierIds: string[]
): Promise<Map<string, ConsolidatedSupplierRating>> {
  const uniqueIds = Array.from(new Set(supplierIds.filter(Boolean)));
  const result = new Map<string, ConsolidatedSupplierRating>();
  if (uniqueIds.length === 0) return result;

  const [buyerRows, adminRows] = await Promise.all([
    tx.supplierRating.findMany({
      where: { supplierId: { in: uniqueIds } },
      select: { supplierId: true, deliveryRating: true, qualityRating: true },
    }),
    tx.adminSupplierReview.findMany({
      where: { supplierId: { in: uniqueIds } },
      select: {
        supplierId: true,
        deliveryServiceRating: true,
        productQualityRating: true,
        serviceConvenienceRating: true,
      },
    }),
  ]);

  const buyerBySupplier = new Map<string, BuyerRatingRow[]>();
  for (const row of buyerRows) {
    if (!row.supplierId) continue;
    const list = buyerBySupplier.get(row.supplierId) ?? [];
    list.push(row);
    buyerBySupplier.set(row.supplierId, list);
  }

  const adminBySupplier = new Map<string, AdminSupplierReviewRow[]>();
  for (const row of adminRows) {
    if (!row.supplierId) continue;
    const list = adminBySupplier.get(row.supplierId) ?? [];
    list.push(row);
    adminBySupplier.set(row.supplierId, list);
  }

  for (const supplierId of uniqueIds) {
    result.set(
      supplierId,
      computeConsolidatedSupplierRating({
        buyerRatings: buyerBySupplier.get(supplierId) ?? [],
        adminReviews: adminBySupplier.get(supplierId) ?? [],
      })
    );
  }

  return result;
}

/**
 * Fetches and consolidates ratings for a single supplier profile.
 */
export async function getConsolidatedSupplierRating(
  tx: RatingsSummaryTxClient,
  supplierId: string
): Promise<ConsolidatedSupplierRating> {
  const map = await getConsolidatedSupplierRatings(tx, [supplierId]);
  return (
    map.get(supplierId) ??
    computeConsolidatedSupplierRating({ buyerRatings: [], adminReviews: [] })
  );
}

export type BuyerBehaviorTxClient = {
  buyerBehaviorReview: {
    findMany: (args: any) => Promise<BuyerBehaviorReviewRow[]>;
  };
  order: {
    findMany: (args: any) => Promise<BuyerOrderTelemetryRow[]>;
  };
  invoice: {
    findMany: (args: any) => Promise<BuyerInvoiceTelemetryRow[]>;
  };
  dispute: {
    findMany: (args: any) => Promise<BuyerDisputeTelemetryRow[]>;
  };
};

/**
 * Batch-fetches and computes Buyer/Contractor repository summaries in 4 queries.
 */
export async function getBuyerBehaviorSummaries(
  tx: BuyerBehaviorTxClient,
  buyerIds: string[]
): Promise<Map<string, BuyerBehaviorSummary>> {
  const uniqueIds = Array.from(new Set(buyerIds.filter(Boolean)));
  const result = new Map<string, BuyerBehaviorSummary>();
  if (uniqueIds.length === 0) return result;

  const [reviewRows, orderRows, invoiceRows, disputeRows] = await Promise.all([
    tx.buyerBehaviorReview.findMany({
      where: { buyerId: { in: uniqueIds } },
      select: {
        buyerId: true,
        paymentPromptnessRating: true,
        orderCommitmentRating: true,
        siteCoordinationRating: true,
        documentationComplianceRating: true,
        riskTier: true,
        recommendedCreditDays: true,
        recommendedTerms: true,
        tags: true,
        createdAt: true,
      },
      orderBy: { createdAt: "desc" },
    }),
    tx.order.findMany({
      where: { userId: { in: uniqueIds } },
      select: { userId: true, status: true, paymentStatus: true },
    }),
    tx.invoice.findMany({
      where: { builderId: { in: uniqueIds } },
      select: {
        builderId: true,
        status: true,
        paymentStatus: true,
        totalAmount: true,
        amountDue: true,
        paymentDueDays: true,
        paymentDueDate: true,
        invoiceDate: true,
        updatedAt: true,
      },
    }),
    tx.dispute.findMany({
      where: { userId: { in: uniqueIds } },
      select: { userId: true },
    }),
  ]);

  const groupBy = <T>(rows: T[], getKey: (row: T) => string | undefined) => {
    const map = new Map<string, T[]>();
    for (const row of rows) {
      const k = getKey(row);
      if (!k) continue;
      const list = map.get(k) ?? [];
      list.push(row);
      map.set(k, list);
    }
    return map;
  };

  const reviewsByBuyer = groupBy(reviewRows, (r) => r.buyerId);
  const ordersByBuyer = groupBy(orderRows, (o) => o.userId);
  const invoicesByBuyer = groupBy(invoiceRows, (inv) => inv.builderId);
  const disputesByBuyer = groupBy(disputeRows, (d) => d.userId);

  for (const buyerId of uniqueIds) {
    result.set(
      buyerId,
      computeBuyerBehaviorSummary({
        reviews: reviewsByBuyer.get(buyerId) ?? [],
        orders: ordersByBuyer.get(buyerId) ?? [],
        invoices: invoicesByBuyer.get(buyerId) ?? [],
        disputesCount: (disputesByBuyer.get(buyerId) ?? []).length,
      })
    );
  }

  return result;
}

/**
 * Fetches and computes the Buyer/Contractor repository summary for a single buyer.
 */
export async function getBuyerBehaviorSummary(
  tx: BuyerBehaviorTxClient,
  buyerId: string
): Promise<BuyerBehaviorSummary> {
  const map = await getBuyerBehaviorSummaries(tx, [buyerId]);
  return (
    map.get(buyerId) ??
    computeBuyerBehaviorSummary({ reviews: [], orders: [], invoices: [], disputesCount: 0 })
  );
}
