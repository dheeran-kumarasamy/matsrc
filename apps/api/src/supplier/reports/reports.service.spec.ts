import { describe, expect, it, vi } from "vitest";
import { OrderStatus } from "@matsrc/db";
import { SupplierReportsService } from "./reports.service";

describe("SupplierReportsService.getSummary", () => {
  it("includes consolidatedRating alongside order and enquiry summary figures", async () => {
    const prisma: any = {
      orderItem: {
        findMany: vi.fn().mockResolvedValue([
          {
            orderId: "ord-1",
            productId: "prod-1",
            quantity: 10,
            unitPrice: 500,
            order: { status: OrderStatus.DELIVERED },
            product: { name: "OPC 53 Cement" },
          },
        ]),
      },
      purchaseOrder: {
        count: vi.fn().mockResolvedValue(1),
      },
      supplierRating: {
        findMany: vi.fn().mockResolvedValue([
          { supplierId: "sup-1", deliveryRating: 5, qualityRating: 4 },
        ]),
      },
      adminSupplierReview: {
        findMany: vi.fn().mockResolvedValue([
          {
            supplierId: "sup-1",
            deliveryServiceRating: 5,
            productQualityRating: 5,
            serviceConvenienceRating: 4,
          },
        ]),
      },
    };

    const supplierContext: any = {
      getOrCreateSupplier: vi.fn().mockResolvedValue({
        supplierProfile: { id: "sup-1", companyName: "Apex Supplies" },
      }),
    };

    const service = new SupplierReportsService(prisma, supplierContext);
    const summary = await service.getSummary(
      { userId: "sup-user-1", email: "apex@vendor.in", name: "Apex" },
      30
    );

    expect(summary.ordersDelivered).toBe(1);
    expect(summary.totalTransactionValue).toBe(5000);
    expect(summary.consolidatedRating).toMatchObject({
      totalRatings: 2,
      avgDeliveryRating: 5,
      avgQualityRating: 4.5,
      avgServiceConvenienceRating: 4,
      overallRating: 4.6,
      insufficientData: true,
    });
  });
});
