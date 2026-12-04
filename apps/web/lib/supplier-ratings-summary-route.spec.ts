import { beforeEach, describe, expect, it, vi } from "vitest";

const supplierRatingFindMany = vi.fn();
const adminSupplierReviewFindMany = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    supplierRating: { findMany: (...args: unknown[]) => supplierRatingFindMany(...args) },
    adminSupplierReview: {
      findMany: (...args: unknown[]) => adminSupplierReviewFindMany(...args),
    },
  },
}));

describe("GET /api/proxy/public/suppliers/[supplierId]/ratings/summary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns consolidated buyer and admin ratings with no-store Cache-Control", async () => {
    supplierRatingFindMany.mockResolvedValue([
      { supplierId: "sup-1", deliveryRating: 5, qualityRating: 4 },
      { supplierId: "sup-1", deliveryRating: 4, qualityRating: 4 },
      { supplierId: "sup-1", deliveryRating: 5, qualityRating: 5 },
    ]);
    adminSupplierReviewFindMany.mockResolvedValue([
      {
        supplierId: "sup-1",
        deliveryServiceRating: 5,
        productQualityRating: 4,
        serviceConvenienceRating: 5,
      },
      {
        supplierId: "sup-1",
        deliveryServiceRating: 4,
        productQualityRating: 5,
        serviceConvenienceRating: 5,
      },
    ]);

    const { GET } = await import("@/app/api/proxy/public/suppliers/[supplierId]/ratings/summary/route");
    const response = await GET(new Request("http://localhost/api/proxy/public/suppliers/sup-1/ratings/summary"), {
      params: { supplierId: "sup-1" },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("no-store");

    const data = await response.json();
    expect(data).toMatchObject({
      totalRatings: 5,
      insufficientData: false,
      avgDeliveryRating: 4.6,
      avgQualityRating: 4.4,
      avgServiceConvenienceRating: 5,
      buyer: { count: 3 },
      admin: { count: 2 },
    });
    expect(typeof data.overallRating).toBe("number");
  });
});
