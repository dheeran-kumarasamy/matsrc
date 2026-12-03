import { describe, it, expect, vi, beforeEach } from "vitest";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { AdminOrderQuotesService } from "./admin-order-quotes.service";
import { MarkupType, ReviewAction } from "./dto/review-supplier-quote.dto";
import { SupplierQuoteStatus } from "@matsrc/db";

describe("AdminOrderQuotesService", () => {
  let service: AdminOrderQuotesService;
  let prisma: any;
  let markupService: any;

  beforeEach(() => {
    prisma = {
      order: {
        findUnique: vi.fn(),
        findMany: vi.fn(),
      },
      supplierQuote: {
        findFirst: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
      },
    };
    markupService = {
      resolveMarkupForProduct: vi.fn(),
    };
    service = new AdminOrderQuotesService(prisma, markupService);
  });

  describe("getQuotes", () => {
    it("throws NotFoundException if order does not exist", async () => {
      prisma.order.findUnique.mockResolvedValue(null);
      await expect(service.getQuotes("non-existent")).rejects.toThrow(NotFoundException);
    });

    it("returns quotes with suggested markup preview and lock status", async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: "order-1",
        enquiryId: "EQ-001",
        status: "PLACED",
        paymentStatus: "PENDING",
        selectedSupplierId: null,
        selectedQuoteId: null,
        user: { name: "Builder Bob", email: "bob@example.com", phone: "9876543210" },
        items: [{ id: "item-1", quantity: 10, product: { id: "p-1", name: "Steel", unit: "MT", categoryId: "c-1" } }],
        purchaseOrders: [],
        supplierQuotes: [
          {
            id: "quote-1",
            enquiryId: "order-1",
            supplierId: "sup-1",
            supplier: { id: "sup-1", companyName: "Tata Steel" },
            lineItemId: "item-1",
            lineItem: { quantity: 10, product: { id: "p-1", name: "Steel", unit: "MT", categoryId: "c-1" } },
            unitPrice: 50000,
            currency: "INR",
            leadTimeDays: 3,
            status: SupplierQuoteStatus.PENDING_ADMIN_REVIEW,
            sentToBuyerAt: null,
            reviewedByAdminId: null,
            adminNotes: null,
            createdAt: new Date(),
            quantity: 10,
            gstRatePercent: 18,
            buyerUnitPrice: null,
            markupPercent: null,
            markupAmount: null,
          },
        ],
      });

      markupService.resolveMarkupForProduct.mockResolvedValue({
        supplierUnitPrice: 50000,
        buyerUnitPrice: 52500,
        markupPercent: 5,
        markupAmount: 2500,
      });

      const result = await service.getQuotes("order-1");
      expect(result.orderId).toBe("order-1");
      expect(result.isLocked).toBe(false);
      expect(result.quotes).toHaveLength(1);
      expect(result.quotes[0]).toMatchObject({
        id: "quote-1",
        supplierUnitPrice: 50000,
        buyerUnitPrice: 52500,
        markupPercent: 5,
        markupAmount: 2500,
        status: SupplierQuoteStatus.PENDING_ADMIN_REVIEW,
        isCurrentlySelected: false,
      });
    });

    it("identifies order as locked when paymentStatus is PAID", async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: "order-1",
        status: "PROCESSING",
        paymentStatus: "PAID",
        user: null,
        items: [],
        purchaseOrders: [],
        supplierQuotes: [],
      });

      const result = await service.getQuotes("order-1");
      expect(result.isLocked).toBe(true);
      expect(result.lockReason).toBe("Payment completed");
    });

    it("identifies order as locked when purchase order has been generated", async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: "order-1",
        status: "PROCESSING",
        paymentStatus: "PENDING",
        user: null,
        items: [],
        purchaseOrders: [{ id: "po-1", poNumber: "PO-2026-00001", status: "ISSUED", version: 1 }],
        supplierQuotes: [],
      });

      const result = await service.getQuotes("order-1");
      expect(result.isLocked).toBe(true);
      expect(result.lockReason).toBe("Purchase Order generated");
    });

    it("identifies order as locked when order status is CANCELLED", async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: "order-1",
        status: "CANCELLED",
        paymentStatus: "PENDING",
        user: null,
        items: [],
        purchaseOrders: [],
        supplierQuotes: [],
      });

      const result = await service.getQuotes("order-1");
      expect(result.isLocked).toBe(true);
      expect(result.lockReason).toBe("Enquiry has been cancelled.");
    });
  });

  describe("reviewQuote", () => {
    it("rejects review if order is cancelled", async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: "order-1",
        status: "CANCELLED",
        paymentStatus: "PENDING",
        purchaseOrders: [],
      });

      await expect(
        service.reviewQuote("order-1", "q-1", { action: ReviewAction.SEND_TO_BUYER }, "admin-1")
      ).rejects.toThrow(BadRequestException);
    });
    it("rejects review if order is locked by payment", async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: "order-1",
        paymentStatus: "PAID",
        purchaseOrders: [],
      });

      await expect(
        service.reviewQuote("order-1", "q-1", { action: ReviewAction.SEND_TO_BUYER }, "admin-1")
      ).rejects.toThrow(BadRequestException);
    });

    it("rejects review if order is locked by purchase order", async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: "order-1",
        paymentStatus: "PENDING",
        purchaseOrders: [{ id: "po-1" }],
      });

      await expect(
        service.reviewQuote("order-1", "q-1", { action: ReviewAction.SEND_TO_BUYER }, "admin-1")
      ).rejects.toThrow(BadRequestException);
    });

    it("successfully rejects a quote when action is REJECT", async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: "order-1",
        paymentStatus: "PENDING",
        purchaseOrders: [],
      });
      prisma.supplierQuote.findFirst.mockResolvedValue({
        id: "q-1",
        enquiryId: "order-1",
        lineItem: { product: {} },
      });
      prisma.supplierQuote.update.mockResolvedValue({
        id: "q-1",
        status: SupplierQuoteStatus.REJECTED,
        adminNotes: "Price too high",
      });

      const result = await service.reviewQuote(
        "order-1",
        "q-1",
        { action: ReviewAction.REJECT, adminNotes: "Price too high" },
        "admin-1"
      );

      expect(result.action).toBe("REJECTED");
      expect(prisma.supplierQuote.update).toHaveBeenCalledWith({
        where: { id: "q-1" },
        data: {
          status: SupplierQuoteStatus.REJECTED,
          reviewedByAdminId: "admin-1",
          adminNotes: "Price too high",
        },
      });
    });

    it("updates quote with custom markupPercent and sets status to SENT_TO_BUYER", async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: "order-1",
        paymentStatus: "PENDING",
        purchaseOrders: [],
      });
      prisma.supplierQuote.findFirst.mockResolvedValue({
        id: "q-1",
        enquiryId: "order-1",
        unitPrice: 100,
        quantity: 5,
        gstRatePercent: 18,
        lineItem: { quantity: 5, product: { id: "p-1", categoryId: "c-1" } },
      });
      prisma.supplierQuote.update.mockImplementation(async ({ data }: any) => ({
        id: "q-1",
        ...data,
      }));

      const result = await service.reviewQuote(
        "order-1",
        "q-1",
        { action: ReviewAction.SEND_TO_BUYER, markupPercent: 10 },
        "admin-1"
      );

      expect(result.action).toBe("SENT_TO_BUYER");
      expect(prisma.supplierQuote.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "q-1" },
          data: expect.objectContaining({
            status: SupplierQuoteStatus.SENT_TO_BUYER,
            buyerUnitPrice: 110,
            markupPercent: 10,
            markupAmount: 10,
            lineSubtotal: 550, // 5 * 110
            gstAmount: 99,     // 18% of 550
            lineTotal: 649,    // 550 + 99
          }),
        })
      );
    });

    it("updates quote with flat buyerUnitPrice and computes derived markupPercent", async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: "order-1",
        paymentStatus: "PENDING",
        purchaseOrders: [],
      });
      prisma.supplierQuote.findFirst.mockResolvedValue({
        id: "q-1",
        enquiryId: "order-1",
        unitPrice: 100,
        quantity: 2,
        gstRatePercent: 18,
        lineItem: { quantity: 2, product: { id: "p-1", categoryId: "c-1" } },
      });
      prisma.supplierQuote.update.mockImplementation(async ({ data }: any) => ({
        id: "q-1",
        ...data,
      }));

      const result = await service.reviewQuote(
        "order-1",
        "q-1",
        { action: ReviewAction.SEND_TO_BUYER, buyerUnitPrice: 125 },
        "admin-1"
      );

      expect(result.action).toBe("SENT_TO_BUYER");
      expect(prisma.supplierQuote.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "q-1" },
          data: expect.objectContaining({
            status: SupplierQuoteStatus.SENT_TO_BUYER,
            buyerUnitPrice: 125,
            markupPercent: 25,
            markupAmount: 25,
          }),
        })
      );
    });

    it("updates quote with explicit FLAT per-unit markupAmount without percentage rounding drift", async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: "order-1",
        paymentStatus: "PENDING",
        purchaseOrders: [],
      });
      prisma.supplierQuote.findFirst.mockResolvedValue({
        id: "q-flat",
        enquiryId: "order-1",
        unitPrice: 74000,
        quantity: 2,
        gstRatePercent: 18,
        lineItem: { quantity: 2, product: { id: "p-1", categoryId: "c-1" } },
      });
      prisma.supplierQuote.update.mockImplementation(async ({ data }: any) => ({
        id: "q-flat",
        ...data,
      }));

      const result = await service.reviewQuote(
        "order-1",
        "q-flat",
        {
          action: ReviewAction.SEND_TO_BUYER,
          markupType: MarkupType.FLAT,
          markupAmount: 500,
          markupPercent: 0.68,
        },
        "admin-1"
      );

      expect(result.action).toBe("SENT_TO_BUYER");
      expect(prisma.supplierQuote.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "q-flat" },
          data: expect.objectContaining({
            status: SupplierQuoteStatus.SENT_TO_BUYER,
            buyerUnitPrice: 74500,
            markupAmount: 500,
            markupPercent: 0.68,
          }),
        })
      );
    });

    it("updates quote authoritatively from markupPercent when markupType is PERCENT", async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: "order-1",
        paymentStatus: "PENDING",
        purchaseOrders: [],
      });
      prisma.supplierQuote.findFirst.mockResolvedValue({
        id: "q-pct",
        enquiryId: "order-1",
        unitPrice: 1000,
        quantity: 3,
        gstRatePercent: 18,
        lineItem: { quantity: 3, product: { id: "p-1", categoryId: "c-1" } },
      });
      prisma.supplierQuote.update.mockImplementation(async ({ data }: any) => ({
        id: "q-pct",
        ...data,
      }));

      await service.reviewQuote(
        "order-1",
        "q-pct",
        {
          action: ReviewAction.SEND_TO_BUYER,
          markupType: MarkupType.PERCENT,
          markupPercent: 5,
          buyerUnitPrice: 9999, // ignored when markupType is PERCENT
        },
        "admin-1"
      );

      expect(prisma.supplierQuote.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "q-pct" },
          data: expect.objectContaining({
            buyerUnitPrice: 1050,
            markupPercent: 5,
            markupAmount: 50,
          }),
        })
      );
    });
  });

  describe("listOrders", () => {
    it("returns list of orders with quote counts and pendingReviewCount", async () => {
      prisma.order.findMany.mockResolvedValue([
        {
          id: "order-1",
          orderNumber: "OD/001",
          enquiryId: "EQ/001",
          status: "PLACED",
          paymentStatus: "PENDING",
          createdAt: new Date(),
          user: { id: "u-1", name: "Builder A", email: "builder@a.com", phone: "123" },
          items: [{ id: "i-1", quantity: 5, product: { id: "p-1", name: "TMT Bar", unit: "MT" } }],
          purchaseOrders: [],
          supplierQuotes: [
            { id: "q-1", supplierId: "sup-1", status: SupplierQuoteStatus.PENDING_ADMIN_REVIEW, unitPrice: 50000, buyerUnitPrice: null },
            { id: "q-2", supplierId: "sup-2", status: SupplierQuoteStatus.SENT_TO_BUYER, unitPrice: 51000, buyerUnitPrice: 53550 },
          ],
        },
      ]);

      const result = await service.listOrders();
      expect(result).toHaveLength(1);
      expect(result[0].pendingReviewCount).toBe(1);
      expect(result[0].sentToBuyerCount).toBe(1);
      expect(result[0].totalQuotesCount).toBe(2);
      expect(result[0].isLocked).toBe(false);
    });

    it("groups multiple line item quotes from the same supplier as 1 supplier quotation", async () => {
      prisma.order.findMany.mockResolvedValue([
        {
          id: "order-2",
          orderNumber: "OD/002",
          enquiryId: "EQ/2608/00002",
          status: "DISPATCHED",
          paymentStatus: "PAID",
          createdAt: new Date(),
          user: { id: "u-1", name: "Builder", email: "builder@test.com", phone: "123" },
          items: [
            { id: "i-1", quantity: 1, product: { id: "p-1", name: "Item 1", unit: "MT" } },
            { id: "i-2", quantity: 1, product: { id: "p-2", name: "Item 2", unit: "MT" } },
          ],
          purchaseOrders: [],
          supplierQuotes: [
            { id: "q-1", supplierId: "sup-1", status: SupplierQuoteStatus.SENT_TO_BUYER, unitPrice: 50000, buyerUnitPrice: 52500 },
            { id: "q-2", supplierId: "sup-1", status: SupplierQuoteStatus.SENT_TO_BUYER, unitPrice: 51000, buyerUnitPrice: 53550 },
          ],
        },
      ]);

      const result = await service.listOrders();
      expect(result[0].totalQuotesCount).toBe(1);
      expect(result[0].sentToBuyerCount).toBe(1);
      expect(result[0].pendingReviewCount).toBe(0);
    });

    it("deduplicates revised quotes per (supplierId, lineItemId) in listOrders so latest revision status wins", async () => {
      prisma.order.findMany.mockResolvedValue([
        {
          id: "order-rev",
          orderNumber: null,
          enquiryId: "EQ/2609/00006",
          status: "PLACED",
          paymentStatus: "PENDING",
          createdAt: new Date(),
          user: { id: "u-1", name: "Builder", email: "builder@test.com", phone: "123" },
          items: [{ id: "i-1", quantity: 2, product: { id: "p-1", name: "TMT", unit: "MT" } }],
          purchaseOrders: [],
          supplierQuotes: [
            {
              id: "q-new",
              supplierId: "sup-1",
              lineItemId: "i-1",
              status: SupplierQuoteStatus.PENDING_ADMIN_REVIEW,
              unitPrice: 63000,
              buyerUnitPrice: null,
              createdAt: new Date("2026-12-01T14:15:00Z"),
            },
            {
              id: "q-old",
              supplierId: "sup-1",
              lineItemId: "i-1",
              status: SupplierQuoteStatus.SENT_TO_BUYER,
              unitPrice: 65000,
              buyerUnitPrice: 66000,
              createdAt: new Date("2026-12-01T14:05:00Z"),
            },
          ],
        },
      ]);

      const result = await service.listOrders();
      expect(result[0].totalQuotesCount).toBe(1);
      expect(result[0].pendingReviewCount).toBe(1);
      expect(result[0].sentToBuyerCount).toBe(0);
    });
  });

  describe("revision deduplication, supplierSummaries & reviewBatch", () => {
    it("deduplicates revised line quotes to latest per (supplierId, lineItemId) and counts order-level charges once per supplier", async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: "order-rev",
        enquiryId: "EQ/2609/00006",
        status: "PLACED",
        paymentStatus: "PENDING",
        selectedSupplierId: null,
        selectedQuoteId: null,
        user: { name: "Builder", email: "b@test.com", phone: "123" },
        items: [
          { id: "item-1", quantity: 2, product: { id: "p-1", name: "25mm TMT", unit: "MT", categoryId: "c-1" } },
          { id: "item-2", quantity: 1, product: { id: "p-2", name: "16mm TMT", unit: "MT", categoryId: "c-1" } },
        ],
        purchaseOrders: [],
        supplierQuotes: [
          {
            id: "s1-i1-v2",
            enquiryId: "order-rev",
            supplierId: "sup-1",
            supplier: { id: "sup-1", companyName: "Hindustan Hardwares" },
            lineItemId: "item-1",
            lineItem: { quantity: 2, product: { id: "p-1", name: "25mm TMT", unit: "MT", categoryId: "c-1" } },
            unitPrice: 1000,
            currency: "INR",
            leadTimeDays: 3,
            freightCharges: 1000,
            loadingCharges: 0,
            unloadingCharges: 0,
            otherCharges: 0,
            status: SupplierQuoteStatus.PENDING_ADMIN_REVIEW,
            sentToBuyerAt: null,
            reviewedByAdminId: null,
            adminNotes: null,
            createdAt: new Date("2026-12-01T14:15:00Z"),
            quantity: 2,
            gstRatePercent: 18,
            buyerUnitPrice: null,
            markupPercent: null,
            markupAmount: null,
          },
          {
            id: "s1-i1-v1",
            enquiryId: "order-rev",
            supplierId: "sup-1",
            supplier: { id: "sup-1", companyName: "Hindustan Hardwares" },
            lineItemId: "item-1",
            lineItem: { quantity: 2, product: { id: "p-1", name: "25mm TMT", unit: "MT", categoryId: "c-1" } },
            unitPrice: 1200,
            currency: "INR",
            leadTimeDays: 3,
            freightCharges: 1000,
            status: SupplierQuoteStatus.PENDING_ADMIN_REVIEW,
            sentToBuyerAt: null,
            reviewedByAdminId: null,
            adminNotes: null,
            createdAt: new Date("2026-12-01T14:06:00Z"),
            quantity: 2,
            gstRatePercent: 18,
            buyerUnitPrice: null,
            markupPercent: null,
            markupAmount: null,
          },
          {
            id: "s1-i2-v1",
            enquiryId: "order-rev",
            supplierId: "sup-1",
            supplier: { id: "sup-1", companyName: "Hindustan Hardwares" },
            lineItemId: "item-2",
            lineItem: { quantity: 1, product: { id: "p-2", name: "16mm TMT", unit: "MT", categoryId: "c-1" } },
            unitPrice: 500,
            currency: "INR",
            leadTimeDays: 3,
            freightCharges: 1000,
            status: SupplierQuoteStatus.PENDING_ADMIN_REVIEW,
            sentToBuyerAt: null,
            reviewedByAdminId: null,
            adminNotes: null,
            createdAt: new Date("2026-12-01T14:15:00Z"),
            quantity: 1,
            gstRatePercent: 18,
            buyerUnitPrice: null,
            markupPercent: null,
            markupAmount: null,
          },
        ],
      });

      markupService.resolveMarkupForProduct.mockResolvedValue(null);

      const result = await service.getQuotes("order-rev");
      expect(result.quotes.map((q) => q.id)).toEqual(["s1-i1-v2", "s1-i2-v1"]);
      expect(result.supplierSummaries).toHaveLength(1);
      // Base: 2*1000 + 1*500 = 2500; +18% GST = 2950; Freight once: 1000 + 18% GST = 1180 -> 4130
      expect(result.supplierSummaries[0]).toMatchObject({
        supplierId: "sup-1",
        quotedItemCount: 2,
        totalOrderItemCount: 2,
        supplierBaseSubtotal: 2500,
        buyerItemsTotal: 2950,
        chargesSubtotal: 1000,
        chargesTotal: 1180,
        buyerGrandTotal: 4130,
      });
    });

    it("reviewBatch approves multiple lines and supersedes older revisions", async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: "order-1",
        paymentStatus: "PENDING",
        purchaseOrders: [],
      });
      prisma.supplierQuote.findFirst
        .mockResolvedValueOnce({
          id: "q-1",
          enquiryId: "order-1",
          supplierId: "sup-1",
          lineItemId: "item-1",
          unitPrice: 100,
          quantity: 2,
          gstRatePercent: 18,
          lineItem: { quantity: 2, product: { id: "p-1", categoryId: "c-1" } },
        })
        .mockResolvedValueOnce({
          id: "q-2",
          enquiryId: "order-1",
          supplierId: "sup-1",
          lineItemId: "item-2",
          unitPrice: 200,
          quantity: 1,
          gstRatePercent: 18,
          lineItem: { quantity: 1, product: { id: "p-2", categoryId: "c-1" } },
        });
      prisma.supplierQuote.update.mockImplementation(async ({ where, data }: any) => ({
        id: where.id,
        ...data,
      }));

      const res = await service.reviewBatch(
        "order-1",
        {
          action: ReviewAction.SEND_TO_BUYER,
          items: [
            { quoteId: "q-1", markupPercent: 10 },
            { quoteId: "q-2", markupPercent: 5 },
          ],
        },
        "admin-1"
      );

      expect(res.success).toBe(true);
      expect(res.count).toBe(2);
      expect(prisma.supplierQuote.updateMany).toHaveBeenCalledTimes(2);
    });

    it("reviewBatch forwards FLAT per-unit and PERCENT markup modes across batch items", async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: "order-1",
        paymentStatus: "PENDING",
        purchaseOrders: [],
      });
      prisma.supplierQuote.findFirst
        .mockResolvedValueOnce({
          id: "q-1",
          enquiryId: "order-1",
          supplierId: "sup-1",
          lineItemId: "item-1",
          unitPrice: 74000,
          quantity: 1,
          gstRatePercent: 18,
          lineItem: { quantity: 1, product: { id: "p-1", categoryId: "c-1" } },
        })
        .mockResolvedValueOnce({
          id: "q-2",
          enquiryId: "order-1",
          supplierId: "sup-1",
          lineItemId: "item-2",
          unitPrice: 60000,
          quantity: 2,
          gstRatePercent: 18,
          lineItem: { quantity: 2, product: { id: "p-2", categoryId: "c-1" } },
        });
      prisma.supplierQuote.update.mockImplementation(async ({ where, data }: any) => ({
        id: where.id,
        ...data,
      }));

      const res = await service.reviewBatch(
        "order-1",
        {
          action: ReviewAction.SEND_TO_BUYER,
          items: [
            { quoteId: "q-1", markupType: MarkupType.FLAT, markupAmount: 500 },
            { quoteId: "q-2", markupType: MarkupType.PERCENT, markupPercent: 5 },
          ],
        },
        "admin-1"
      );

      expect(res.success).toBe(true);
      expect(res.count).toBe(2);
      expect(prisma.supplierQuote.update).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          where: { id: "q-1" },
          data: expect.objectContaining({
            buyerUnitPrice: 74500,
            markupAmount: 500,
            markupPercent: 0.68,
          }),
        })
      );
      expect(prisma.supplierQuote.update).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          where: { id: "q-2" },
          data: expect.objectContaining({
            buyerUnitPrice: 63000,
            markupPercent: 5,
            markupAmount: 3000,
          }),
        })
      );
    });
  });
});
