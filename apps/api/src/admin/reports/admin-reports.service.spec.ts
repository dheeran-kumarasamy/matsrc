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
  it("applies date range and status filters and builds masked report data", async () => {
    const findMany = vi.fn().mockResolvedValue(makeOrdersFixture());
    const service = new AdminReportsService({ order: { findMany } } as any);

    const result = await service.getSupplierRatesReport({
      dateFrom: "2026-12-01",
      dateTo: "2026-12-10",
      status: "PROCESSING",
      maskSupplier: "1",
      maskBuyer: "1",
    });

    const where = findMany.mock.calls[0][0].where;
    expect(where.status).toBe("PROCESSING");
    expect(where.createdAt.gte).toBeInstanceOf(Date);
    expect(where.createdAt.lte).toBeInstanceOf(Date);
    expect(result.report.rows).toHaveLength(2);
    expect(result.report.rows[0].buyerName).toBe("Buyer 1");
    expect(result.report.rows[0].supplierName).toBe("Supplier 1");
    expect(result.report.rows[1].supplierName).toBe("Supplier 2");
  });

  it("renders valid PDF buffer for masked/unmasked supplier rates report", async () => {
    const findMany = vi.fn().mockResolvedValue(makeOrdersFixture());
    const service = new AdminReportsService({ order: { findMany } } as any);
    const { report } = await service.getSupplierRatesReport({ maskSupplier: "1" });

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
  });

  it("exports CSV and PDF from controller and rejects invalid formats", async () => {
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
      "1",
      "0",
      "0"
    );
    expect(csvRes.headers["Content-Type"]).toContain("text/csv");
    expect(csvRes.headers["Content-Disposition"]).toContain("supplier-rates-report_2026-12-01_to_2026-12-10.csv");
    expect(String(csvRes.payload)).toContain("Supplier 1");
    expect(String(csvRes.payload)).toContain("Plumeria Infra");

    const pdfRes = makeRes();
    await controller.exportSupplierRates(
      pdfRes as any,
      "pdf",
      "2026-12-01",
      "2026-12-10",
      "ALL",
      undefined,
      "0",
      "1",
      "0"
    );
    expect(pdfRes.headers["Content-Type"]).toBe("application/pdf");
    expect(pdfRes.headers["Content-Disposition"]).toContain("supplier-rates-report_2026-12-01_to_2026-12-10.pdf");
    expect(Buffer.isBuffer(pdfRes.payload)).toBe(true);

    const badRes = makeRes();
    await expect(controller.exportSupplierRates(badRes as any, "xlsx")).rejects.toThrow(BadRequestException);
  });
});

