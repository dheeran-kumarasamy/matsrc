import { BadRequestException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { AdminReportsController } from "./admin-reports.controller";
import { AdminReportsService } from "./admin-reports.service";
import { renderSupplierRatesReportPdf } from "./supplier-rates-report-pdf.util";

function makeOrdersFixture() {
  return [
    {
      id: "ord-1",
      enquiryId: "EQ/2609/00009",
      orderNumber: null,
      status: "PROCESSING",
      createdAt: new Date("2026-12-07T06:00:00.000Z"),
      selectedSupplierId: "sup-1",
      selectedQuoteId: "q-1",
      userId: "buyer-1",
      user: { id: "buyer-1", name: "Plumeria Infra", email: "buyer@example.com" },
      items: [
        {
          id: "item-1",
          productId: "prod-1",
          supplierId: "sup-1",
          quantity: 2,
          unitPrice: "63500",
          supplierUnitPrice: "62500",
          product: { id: "prod-1", name: "Vizag Steel 12mm TMT Bar Fe 500/550D", unit: "MT" },
          supplier: { id: "sup-1", companyName: "Pioneer Steel" },
          candidates: [
            { supplierId: "sup-1", unitPrice: "65000", rank: 0, status: "ACCEPTED", supplier: { id: "sup-1", companyName: "Pioneer Steel" } },
            { supplierId: "sup-2", unitPrice: "66000", rank: 1, status: "DECLINED", supplier: { id: "sup-2", companyName: "Ramesh Steel" } },
          ],
          supplierQuotes: [
            {
              id: "q-1",
              supplierId: "sup-1",
              lineItemId: "item-1",
              unitPrice: "62500",
              buyerUnitPrice: "63500",
              freightCharges: "500",
              loadingCharges: null,
              unloadingCharges: null,
              otherCharges: null,
              leadTimeDays: 2,
              status: "SENT_TO_BUYER",
              createdAt: new Date("2026-12-07T06:15:00.000Z"),
              supplier: { id: "sup-1", companyName: "Pioneer Steel" },
            },
            {
              id: "q-2",
              supplierId: "sup-2",
              lineItemId: "item-1",
              unitPrice: "62900",
              buyerUnitPrice: "62900",
              freightCharges: null,
              loadingCharges: null,
              unloadingCharges: null,
              otherCharges: null,
              leadTimeDays: 3,
              status: "REJECTED",
              createdAt: new Date("2026-12-07T06:10:00.000Z"),
              supplier: { id: "sup-2", companyName: "Ramesh Steel" },
            },
          ],
        },
      ],
    },
  ];
}

describe("AdminReportsService & AdminReportsController", () => {
  it("applies date range, status, masking, and custom fields cleanly", async () => {
    const findMany = vi.fn().mockResolvedValue(makeOrdersFixture());
    const service = new AdminReportsService({ order: { findMany } } as any);

    const result = await service.getSupplierRatesReport({
      dateFrom: "2026-12-01",
      dateTo: "2026-12-10",
      status: "PROCESSING",
      fields: "orderRef,productName,supplierColumns,lowestRate",
      maskSupplier: "1",
      maskBuyer: "1",
    });

    const where = findMany.mock.calls[0][0].where;
    expect(where.status).toBe("PROCESSING");
    expect(where.createdAt.gte).toBeInstanceOf(Date);
    expect(where.createdAt.lte).toBeInstanceOf(Date);
    expect(result.report.rows).toHaveLength(1);
    expect(result.report.suppliers.map((s) => s.supplierName)).toEqual(["Supplier 1", "Supplier 2"]);
    expect(result.report.rows[0].buyerName).toBe("Buyer 1");
    expect(result.report.selectedFields).toEqual(["orderRef", "productName", "supplierColumns", "lowestRate"]);
  });

  it("renders valid PDF buffer for comparable masked/custom-field report", async () => {
    const findMany = vi.fn().mockResolvedValue(makeOrdersFixture());
    const service = new AdminReportsService({ order: { findMany } } as any);
    const { report } = await service.getSupplierRatesReport({
      maskSupplier: "1",
      fields: "orderRef,productName,quantity,supplierColumns,lowestRate,highestRate,rateSpread",
    });

    const buf = await renderSupplierRatesReportPdf(report, {
      dateFrom: "2026-12-01",
      dateTo: "2026-12-10",
      statusFilter: "ALL",
      maskSupplier: true,
      maskBuyer: false,
      includeCandidateRates: false,
    });

    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    const singlePageMatches = buf.toString("latin1").match(/\/Type \/Page\b/g) ?? [];
    expect(singlePageMatches).toHaveLength(1);
  });

  it("does not generate trailing blank footer-only pages on multi-page reports", async () => {
    const baseOrder = makeOrdersFixture()[0];
    const baseItem = baseOrder.items[0];
    const manyItems = Array.from({ length: 45 }, (_, idx) => ({
      ...baseItem,
      id: `item-${idx + 1}`,
      product: { id: `prod-${idx + 1}`, name: `Vizag Steel 12mm TMT Bar Fe 500/550D #${idx + 1}`, unit: "MT" },
      supplierQuotes: baseItem.supplierQuotes.map((q) => ({ ...q, id: `${q.id}-${idx}`, lineItemId: `item-${idx + 1}` })),
    }));
    const findMany = vi.fn().mockResolvedValue([{ ...baseOrder, items: manyItems }]);
    const service = new AdminReportsService({ order: { findMany } } as any);
    const { report } = await service.getSupplierRatesReport({
      maskSupplier: "1",
      maskBuyer: "1",
      fields: "orderRef,orderDate,productName,quantity,supplierColumns,rateSpread",
    });

    const buf = await renderSupplierRatesReportPdf(report, {
      statusFilter: "ALL",
      maskSupplier: true,
      maskBuyer: true,
      includeCandidateRates: false,
    });
    const pageMatches = buf.toString("latin1").match(/\/Type \/Page\b/g) ?? [];
    expect(pageMatches.length).toBeGreaterThanOrEqual(2);
    expect(pageMatches.length).toBeLessThanOrEqual(4);
  });

  it("exports customized comparable CSV and PDF from controller and rejects invalid formats", async () => {
    const findMany = vi.fn().mockResolvedValue(makeOrdersFixture());
    const service = new AdminReportsService({ order: { findMany } } as any);
    const controller = new AdminReportsController(service);

    const makeRes = () => {
      const headers: Record<string, string> = {};
      let payload: any = null;
      return {
        headers,
        get payload() {
          return payload;
        },
        setHeader: vi.fn((k: string, v: string) => {
          headers[k] = v;
        }),
        send: vi.fn((body: any) => {
          payload = body;
        }),
      };
    };

    const csvRes = makeRes();
    await controller.exportSupplierRates(
      csvRes as any,
      "csv",
      "2026-12-01",
      "2026-12-10",
      "ALL",
      undefined,
      "orderRef,productName,supplierColumns,lowestRate,rateSpread",
      "1",
      "1",
      "0"
    );
    expect(csvRes.headers["Content-Type"]).toContain("text/csv");
    expect(String(csvRes.payload)).toContain("Supplier 1 Rate (INR),Supplier 2 Rate (INR),Lowest Rate,Rate Spread");
    expect(String(csvRes.payload)).not.toContain("Pioneer Steel");
    expect(String(csvRes.payload)).not.toContain("Buyer Name");

    const pdfRes = makeRes();
    await controller.exportSupplierRates(
      pdfRes as any,
      "pdf",
      "2026-12-01",
      "2026-12-10",
      "ALL",
      undefined,
      undefined,
      "0",
      "1",
      "0"
    );
    expect(pdfRes.headers["Content-Type"]).toBe("application/pdf");
    expect(Buffer.isBuffer(pdfRes.payload)).toBe(true);

    const badRes = makeRes();
    await expect(controller.exportSupplierRates(badRes as any, "xlsx")).rejects.toThrow(BadRequestException);

    const buyerPreview = await controller.previewBuyerDeliveredRates();
    expect(buyerPreview.reportMode).toBe("buyer-delivered");
    expect(buyerPreview.suppliers.map((s) => s.supplierName)).toEqual(["Pioneer Steel"]);
    expect(buyerPreview.rows[0].winningRate).toBe(63500);

    const buyerCsvRes = makeRes();
    await controller.exportBuyerDeliveredRates(buyerCsvRes as any, "csv");
    expect(buyerCsvRes.headers["Content-Disposition"]).toContain("buyer-delivered-rates-report");
    expect(String(buyerCsvRes.payload)).toContain("63500.00 (Lowest, Selected)");
    expect(String(buyerCsvRes.payload)).not.toContain("Ramesh Steel");
    expect(String(buyerCsvRes.payload)).not.toContain("62500.00");

    const buyerPdfRes = makeRes();
    await controller.exportBuyerDeliveredRates(buyerPdfRes as any, "pdf");
    expect(buyerPdfRes.headers["Content-Disposition"]).toContain("buyer-delivered-rates-report");
    expect(Buffer.isBuffer(buyerPdfRes.payload)).toBe(true);
  });

  it("previews and exports per-order margin report (excl. and incl. GST) as CSV and PDF", async () => {
    const marginOrders = [
      {
        id: "ord-m1",
        enquiryId: "EQ/2609/00012",
        orderNumber: null,
        status: "DELIVERED",
        createdAt: new Date("2026-12-20T00:00:00Z"),
        userId: "buyer-1",
        user: { id: "buyer-1", name: "Plumeria Infra", email: "buyer@example.com" },
        selectedSupplierId: "sup-1",
        selectedSupplier: { id: "sup-1", companyName: "Pioneer Steel" },
        totalAmount: "215740.50",
        taxAmount: "39769.29",
        finalPayableAmount: "260709.79",
        freightCharges: "4300.00",
        loadingCharges: "900.00",
        unloadingCharges: "0.00",
        otherCharges: "0.00",
        items: [],
        invoice: {
          id: "inv-9",
          invoiceNumber: "IN/2609/00009",
          status: "GENERATED",
          subtotal: "216343.00",
          taxableValue: "222843.00",
          taxAmount: "40111.74",
          totalAmount: "262955.00",
          roundingAdjustment: "0.26",
        },
        supplierInvoice: {
          id: "si-9",
          status: "CONFIRMED",
          supplierInvoiceNumber: "SUP-9",
          confirmedTaxableValue: "219775.00",
          confirmedTaxAmount: "39559.50",
          confirmedTotalAmount: "259334.50",
          supplierConfirmedTaxableValue: "218441.00",
          supplierConfirmedTaxAmount: "39319.38",
          supplierConfirmedTotalAmount: "257760.00",
        },
      },
    ];
    const findMany = vi.fn().mockResolvedValue(marginOrders);
    const service = new AdminReportsService({ order: { findMany } } as any);
    const controller = new AdminReportsController(service);

    const preview = await controller.previewOrderMargins(undefined, undefined, "ACTIVE");
    expect(findMany.mock.calls[0][0].where.status).toEqual({ not: "CANCELLED" });
    expect(preview.rows).toHaveLength(1);
    expect(preview.rows[0].marginExclGst).toBe(4402);
    expect(preview.rows[0].marginInclGst).toBe(5195);
    expect(preview.rows[0].gstDelta).toBe(792.36);

    const makeRes = () => {
      const headers: Record<string, string> = {};
      let payload: any = null;
      return {
        headers,
        get payload() {
          return payload;
        },
        setHeader: vi.fn((k: string, v: string) => {
          headers[k] = v;
        }),
        send: vi.fn((body: any) => {
          payload = body;
        }),
      };
    };

    const csvRes = makeRes();
    await controller.exportOrderMargins(csvRes as any, "csv", undefined, undefined, "ACTIVE", undefined, undefined, "1", "1");
    expect(csvRes.headers["Content-Disposition"]).toContain("order-margins-report");
    expect(String(csvRes.payload)).toContain("4402.00");
    expect(String(csvRes.payload)).toContain("5195.00");
    expect(String(csvRes.payload)).toContain("Supplier 1");
    expect(String(csvRes.payload)).not.toContain("Pioneer Steel");

    const pdfRes = makeRes();
    await controller.exportOrderMargins(pdfRes as any, "pdf", undefined, undefined, "ACTIVE");
    expect(pdfRes.headers["Content-Type"]).toBe("application/pdf");
    expect(Buffer.isBuffer(pdfRes.payload)).toBe(true);
    expect(pdfRes.payload.subarray(0, 5).toString("ascii")).toBe("%PDF-");

    const badRes = makeRes();
    await expect(controller.exportOrderMargins(badRes as any, "xlsx")).rejects.toThrow(BadRequestException);
  });
});
