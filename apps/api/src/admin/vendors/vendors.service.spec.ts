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
});
