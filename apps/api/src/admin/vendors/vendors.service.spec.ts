import { BadRequestException, NotFoundException } from "@nestjs/common";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { VendorsService } from "./vendors.service";

const {
  mockGetConsolidatedSupplierRatings,
  mockGetConsolidatedSupplierRating,
} = vi.hoisted(() => ({
  mockGetConsolidatedSupplierRatings: vi.fn(),
  mockGetConsolidatedSupplierRating: vi.fn(),
}));

vi.mock("@matsrc/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@matsrc/db")>();
  return {
    ...actual,
    getConsolidatedSupplierRatings: mockGetConsolidatedSupplierRatings,
    getConsolidatedSupplierRating: mockGetConsolidatedSupplierRating,
  };
});

const SAMPLE_CONSOLIDATED = {
  avgDeliveryRating: 4.5,
  avgQualityRating: 4.0,
  avgServiceConvenienceRating: 4.8,
  overallRating: 4.4,
  totalRatings: 4,
  insufficientData: false,
  buyer: { count: 2, avgDelivery: 4.5, avgQuality: 4.0, avgOverall: 4.3 },
  admin: { count: 2, avgDelivery: 4.5, avgQuality: 4.0, avgConvenience: 4.8, avgOverall: 4.4 },
};

function buildService() {
  const prisma: any = {
    user: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
    },
    supplierRating: {
      findMany: vi.fn(),
    },
    adminSupplierReview: {
      findMany: vi.fn(),
      create: vi.fn(),
    },
    order: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
    },
    product: {
      findMany: vi.fn(),
    },
    supplierPayment: {
      findMany: vi.fn(),
    },
    auditLog: {
      findMany: vi.fn().mockResolvedValue([]),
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

  const service = new VendorsService(prisma, adminContext);
  return { service, prisma, adminContext };
}

describe("VendorsService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("findAll", () => {
    it("enriches vendors with supplierProfileId and consolidatedRating", async () => {
      const { service, prisma } = buildService();
      prisma.user.findMany.mockResolvedValue([
        {
          id: "vendor-user-1",
          name: "Apex Cement",
          email: "apex@vendor.in",
          phone: "9999999999",
          kycStatus: "APPROVED",
          updatedAt: new Date("2026-12-01T10:00:00Z"),
          supplierProfile: { id: "sup-1", companyName: "Apex Cement Pvt Ltd" },
          kycDocuments: [{ id: "doc-1" }],
        },
        {
          id: "vendor-user-2",
          name: "Pending Vendor",
          email: "pending@vendor.in",
          phone: null,
          kycStatus: "PENDING",
          updatedAt: new Date("2026-12-02T10:00:00Z"),
          supplierProfile: null,
          kycDocuments: [],
        },
      ]);

      mockGetConsolidatedSupplierRatings.mockResolvedValue(
        new Map([["sup-1", SAMPLE_CONSOLIDATED]])
      );

      const result = await service.findAll();

      expect(mockGetConsolidatedSupplierRatings).toHaveBeenCalledWith(prisma, ["sup-1"]);
      expect(result).toHaveLength(2);
      expect(result[0]).toMatchObject({
        id: "vendor-user-1",
        supplierProfileId: "sup-1",
        companyName: "Apex Cement Pvt Ltd",
        kycDocuments: 1,
        consolidatedRating: SAMPLE_CONSOLIDATED,
      });
      expect(result[1]).toMatchObject({
        id: "vendor-user-2",
        supplierProfileId: null,
        consolidatedRating: null,
      });
    });
  });

  describe("findOne", () => {
    it("returns consolidated rating, buyer ratings, admin reviews, and recent orders", async () => {
      const { service, prisma } = buildService();
      prisma.user.findFirst.mockResolvedValue({
        id: "vendor-user-1",
        name: "Apex Cement",
        supplierProfile: { id: "sup-1", companyName: "Apex Cement Pvt Ltd" },
        kycDocuments: [],
      });
      mockGetConsolidatedSupplierRating.mockResolvedValue(SAMPLE_CONSOLIDATED);
      prisma.supplierRating.findMany.mockResolvedValue([
        {
          id: "br-1",
          orderId: "ord-1",
          deliveryRating: 5,
          qualityRating: 4,
          comment: "Fast delivery",
          receiptFileName: "pod.pdf",
          createdAt: new Date("2026-12-01T10:00:00Z"),
          updatedAt: new Date("2026-12-01T10:00:00Z"),
          builder: { id: "b-1", name: "Builder One", legalName: null, email: "b@test.in" },
          order: { id: "ord-1", enquiryId: "ENQ-1", orderNumber: "ORD-1" },
        },
      ]);
      prisma.adminSupplierReview.findMany.mockResolvedValue([
        {
          id: "ar-1",
          orderId: "ord-1",
          deliveryServiceRating: 4,
          productQualityRating: 5,
          serviceConvenienceRating: 5,
          overallScore: "4.67",
          tags: ["On-time delivery"],
          comment: "Smooth coordination",
          createdAt: new Date("2026-12-02T10:00:00Z"),
          adminUser: { id: "admin-1", name: "Ops Admin", email: "ops@buildohub.in" },
          order: { id: "ord-1", enquiryId: "ENQ-1", orderNumber: "ORD-1" },
        },
      ]);
      prisma.order.findMany.mockResolvedValue([
        { id: "ord-1", enquiryId: "ENQ-1", orderNumber: "ORD-1", status: "DELIVERED" },
      ]);

      const result = await service.findOne("sup-1");

      expect(result.consolidatedRating).toEqual(SAMPLE_CONSOLIDATED);
      expect(result.buyerRatings[0].hasReceipt).toBe(true);
      expect(result.adminReviews[0].overallScore).toBe(4.67);
      expect(result.recentOrders).toHaveLength(1);
    });

    it("throws NotFoundException when vendor does not exist", async () => {
      const { service, prisma } = buildService();
      prisma.user.findFirst.mockResolvedValue(null);

      await expect(service.findOne("missing")).rejects.toThrow(NotFoundException);
    });

    it("returns empty rating/review arrays when supplierProfile is missing", async () => {
      const { service, prisma } = buildService();
      prisma.user.findFirst.mockResolvedValue({
        id: "vendor-user-2",
        supplierProfile: null,
        kycDocuments: [],
      });

      const result = await service.findOne("vendor-user-2");

      expect(result.consolidatedRating).toBeNull();
      expect(result.buyerRatings).toEqual([]);
      expect(result.adminReviews).toEqual([]);
      expect(result.recentOrders).toEqual([]);
    });
  });

  describe("createReview", () => {
    it("creates an admin supplier review, deduplicates tags, logs audit, and returns updated rating", async () => {
      const { service, prisma, adminContext } = buildService();
      prisma.user.findFirst.mockResolvedValue({
        id: "vendor-user-1",
        supplierProfile: { id: "sup-1", companyName: "Apex Cement Pvt Ltd" },
      });
      prisma.order.findFirst.mockResolvedValue({ id: "ord-1" });
      prisma.adminSupplierReview.create.mockResolvedValue({
        id: "ar-new",
        supplierId: "sup-1",
        orderId: "ord-1",
        deliveryServiceRating: 5,
        productQualityRating: 4,
        serviceConvenienceRating: 5,
        overallScore: 4.67,
        tags: ["On-time delivery", "Quality verified"],
        comment: "Strong execution",
        adminUser: { id: "admin-1", name: "Ops Admin", email: "ops@buildohub.in" },
        order: { id: "ord-1", enquiryId: "ENQ-1", orderNumber: "ORD-1" },
      });
      mockGetConsolidatedSupplierRating.mockResolvedValue(SAMPLE_CONSOLIDATED);

      const res = await service.createReview(
        "vendor-user-1",
        {
          deliveryServiceRating: 5,
          productQualityRating: 4,
          serviceConvenienceRating: 5,
          orderId: " ord-1 ",
          tags: [" On-time delivery ", "On-time delivery", "", "Quality verified"],
          comment: "  Strong execution  ",
        },
        { userId: "admin-1", email: "ops@buildohub.in", name: "Ops Admin" }
      );

      expect(adminContext.resolveAdminActor).toHaveBeenCalledWith({
        userId: "admin-1",
        email: "ops@buildohub.in",
        name: "Ops Admin",
      });
      expect(prisma.adminSupplierReview.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            supplierId: "sup-1",
            orderId: "ord-1",
            adminUserId: "admin-1",
            tags: ["On-time delivery", "Quality verified"],
            comment: "Strong execution",
          }),
        })
      );
      expect(prisma.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: "ADMIN_SUPPLIER_REVIEW_CREATED",
            entityId: "ar-new",
          }),
        })
      );
      expect(res.review.overallScore).toBe(4.67);
      expect(res.consolidatedRating).toEqual(SAMPLE_CONSOLIDATED);
    });

    it("rejects orderId belonging to another supplier", async () => {
      const { service, prisma } = buildService();
      prisma.user.findFirst.mockResolvedValue({
        id: "vendor-user-1",
        supplierProfile: { id: "sup-1" },
      });
      prisma.order.findFirst.mockResolvedValue(null);

      await expect(
        service.createReview(
          "vendor-user-1",
          {
            deliveryServiceRating: 4,
            productQualityRating: 4,
            serviceConvenienceRating: 4,
            orderId: "foreign-order",
          },
          { userId: "admin-1" }
        )
      ).rejects.toThrow(BadRequestException);
    });

    it("rejects reviews when supplier profile is not initialized", async () => {
      const { service, prisma } = buildService();
      prisma.user.findFirst.mockResolvedValue({
        id: "vendor-user-2",
        supplierProfile: null,
      });

      await expect(
        service.createReview(
          "vendor-user-2",
          {
            deliveryServiceRating: 4,
            productQualityRating: 4,
            serviceConvenienceRating: 4,
          },
          { userId: "admin-1" }
        )
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe("getActivity", () => {
    it("computes 30d vs 365d vs inception metrics, listings, orders, and timeline", async () => {
      const { service, prisma } = buildService();
      const now = Date.now();
      const daysAgo = (d: number) => new Date(now - d * 24 * 60 * 60 * 1000);

      prisma.user.findFirst.mockResolvedValue({
        id: "vendor-user-1",
        name: "Apex Steel",
        kycStatus: "APPROVED",
        createdAt: daysAgo(500),
        supplierProfile: { id: "sup-1", companyName: "Apex Steel Pvt Ltd", region: "Tamil Nadu", createdAt: daysAgo(500) },
      });

      prisma.product.findMany.mockResolvedValue([
        {
          id: "prod-1",
          name: "TMT 12mm",
          brand: "Vizag",
          grade: "Fe 550D",
          unit: "MT",
          basePrice: "60000.00",
          stock: 10,
          isActive: true,
          isOrderable: true,
          createdAt: daysAgo(10),
          updatedAt: daysAgo(1),
          category: { name: "Steel" },
          brandRef: { name: "Vizag Steel" },
          gradeRef: { name: "Fe 550D" },
          _count: { priceSnapshots: 3 },
        },
        {
          id: "prod-2",
          name: "Binding Wire",
          brand: null,
          grade: null,
          unit: "MT",
          basePrice: "75000.00",
          stock: 2,
          isActive: false,
          isOrderable: true,
          createdAt: daysAgo(450),
          updatedAt: daysAgo(200),
          category: { name: "Steel" },
          brandRef: null,
          gradeRef: null,
          _count: { priceSnapshots: 1 },
        },
      ]);

      prisma.order.findMany.mockResolvedValue([
        {
          id: "ord-recent",
          enquiryId: "EQ/2609/00010",
          orderNumber: "OD/2609/00010",
          status: "DELIVERED",
          paymentStatus: "PAID",
          selectedSupplierId: "sup-1",
          deliveryDate: daysAgo(2),
          createdAt: daysAgo(5),
          items: [
            {
              id: "oi-1",
              supplierId: "sup-1",
              quantity: 2,
              supplierUnitPrice: "60000.00",
              unitPrice: "61000.00",
              product: { name: "TMT 12mm", unit: "MT" },
              candidates: [{ status: "ACCEPTED", declineReason: null, respondedAt: new Date(daysAgo(5).getTime() + 30 * 60_000), createdAt: daysAgo(5) }],
            },
          ],
          supplierQuotes: [{ id: "q-1", lineItemId: "oi-1", createdAt: new Date(daysAgo(5).getTime() + 30 * 60_000) }],
          purchaseOrders: [{ id: "po-1", poNumber: "PO-1", status: "ISSUED", approvedAt: daysAgo(4), createdAt: daysAgo(4) }],
          supplierInvoice: {
            id: "si-1",
            supplierId: "sup-1",
            status: "CONFIRMED",
            supplierInvoiceNumber: "SI-1",
            supplierConfirmedTotalAmount: "141600.00",
            confirmedTotalAmount: "143960.00",
            uploadedAt: daysAgo(3),
            confirmedAt: daysAgo(2),
            payments: [{ amount: "141600.00" }],
          },
        },
        {
          id: "ord-year",
          enquiryId: "EQ/2601/00002",
          orderNumber: null,
          status: "CANCELLED",
          paymentStatus: "PENDING",
          selectedSupplierId: null,
          deliveryDate: null,
          createdAt: daysAgo(120),
          items: [
            {
              id: "oi-2",
              supplierId: "other-sup",
              quantity: 1,
              supplierUnitPrice: "59000.00",
              unitPrice: "60000.00",
              product: { name: "TMT 16mm", unit: "MT" },
              candidates: [{ status: "DECLINED", declineReason: "Out of stock", respondedAt: daysAgo(119), createdAt: daysAgo(120) }],
            },
          ],
          supplierQuotes: [],
          purchaseOrders: [],
          supplierInvoice: null,
          ratings: [],
        },
        {
          id: "ord-old",
          enquiryId: "EQ/2501/00001",
          orderNumber: "OD/2501/00001",
          status: "DELIVERED",
          paymentStatus: "PAID",
          selectedSupplierId: "sup-1",
          deliveryDate: daysAgo(410),
          createdAt: daysAgo(420),
          items: [
            {
              id: "oi-3",
              supplierId: "sup-1",
              quantity: 1,
              supplierUnitPrice: "55000.00",
              unitPrice: "56000.00",
              product: { name: "TMT 10mm", unit: "MT" },
              candidates: [],
            },
          ],
          supplierQuotes: [{ id: "q-old", lineItemId: "oi-3", createdAt: new Date(daysAgo(420).getTime() + 90 * 60_000) }],
          purchaseOrders: [],
          supplierInvoice: null,
          ratings: [],
        },
      ]);

      prisma.supplierPayment.findMany.mockResolvedValue([
        {
          id: "pay-1",
          supplierInvoiceId: "si-1",
          amount: "141600.00",
          paymentMethod: "NEFT",
          paymentDate: daysAgo(1),
          createdAt: daysAgo(1),
          supplierInvoice: { orderId: "ord-recent", supplierInvoiceNumber: "SI-1" },
        },
      ]);

      prisma.supplierRating.findMany.mockResolvedValue([
        {
          id: "sr-1",
          orderId: "ord-recent",
          deliveryRating: 5,
          qualityRating: 4,
          createdAt: daysAgo(1),
          order: { enquiryId: "EQ/2609/00010", orderNumber: "OD/2609/00010" },
        },
      ]);

      prisma.adminSupplierReview.findMany.mockResolvedValue([
        {
          id: "ar-1",
          orderId: "ord-recent",
          overallScore: "4.60",
          createdAt: daysAgo(1),
          order: { enquiryId: "EQ/2609/00010", orderNumber: "OD/2609/00010" },
        },
      ]);

      const activity = await service.getActivity("vendor-user-1");

      expect(activity.listingsSummary).toEqual({ total: 2, active: 1, inactive: 1 });
      expect(activity.performance.last30Days).toMatchObject({
        listingsCreated: 1,
        rfqsReceived: 1,
        quotesSubmitted: 1,
        quoteResponseRate: 100,
        ordersWon: 1,
        ordersServed: 1,
        ordersDeclined: 0,
        fulfillmentRate: 100,
        orderValueServed: 141600,
        totalPaidToSupplier: 141600,
        avgBuyerRating: 4.5,
        buyerRatingCount: 1,
        avgAdminRating: 4.6,
        adminRatingCount: 1,
        avgResponseMinutes: 30,
      });
      expect(activity.performance.last365Days).toMatchObject({
        listingsCreated: 1,
        rfqsReceived: 2,
        quotesSubmitted: 1,
        quoteResponseRate: 50,
        ordersWon: 1,
        ordersServed: 1,
        ordersDeclined: 1,
        orderValueServed: 141600,
      });
      expect(activity.performance.inception).toMatchObject({
        listingsCreated: 2,
        rfqsReceived: 3,
        quotesSubmitted: 2,
        ordersWon: 2,
        ordersServed: 2,
        ordersDeclined: 1,
        fulfillmentRate: 100,
        orderValueServed: 196600,
        totalPaidToSupplier: 141600,
        // (30m on ord-recent + 1440m decline on ord-year + 90m on ord-old) / 3 = 520m
        avgResponseMinutes: 520,
      });
      expect(activity.orders).toHaveLength(3);
      expect(activity.timeline.length).toBeGreaterThanOrEqual(6);
    });

    it("returns empty activity when supplierProfile is missing", async () => {
      const { service, prisma } = buildService();
      prisma.user.findFirst.mockResolvedValue({
        id: "vendor-user-2",
        name: "New Vendor",
        kycStatus: "PENDING",
        createdAt: new Date("2026-12-20T00:00:00Z"),
        supplierProfile: null,
      });

      const activity = await service.getActivity("vendor-user-2");

      expect(activity.supplierProfileId).toBeNull();
      expect(activity.listings).toEqual([]);
      expect(activity.orders).toEqual([]);
      expect(activity.timeline).toHaveLength(1);
    });
  });
});
