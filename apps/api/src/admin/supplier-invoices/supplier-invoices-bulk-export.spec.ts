import { inflateRawSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { SupplierInvoicesService } from "./supplier-invoices.service";

function makeSupplierInvoiceRow(overrides: Record<string, any> = {}) {
  return {
    id: "si-1",
    orderId: "ord-1",
    status: "CONFIRMED",
    fileName: "tax-inv-42.pdf",
    supplierInvoiceNumber: "SUP-42",
    supplierInvoiceDate: new Date("2026-12-02T00:00:00Z"),
    uploadedAt: new Date("2026-12-05T10:00:00Z"),
    confirmedTotalAmount: 10000,
    supplierConfirmedTotalAmount: 9500,
    order: { id: "ord-1", enquiryId: "EQ/2612/00001", orderNumber: "OD/2612/00001" },
    supplier: { id: "sup-1", companyName: "Apex Steel Works" },
    payments: [{ amount: 5000 }],
    ...overrides,
  };
}

describe("SupplierInvoicesService Bulk Export", () => {
  it("filters by supplierId, supplierInvoiceDate||uploadedAt range, and settlementStatus", async () => {
    const prisma: any = {
      supplierInvoice: {
        findMany: vi.fn(async () => [
          makeSupplierInvoiceRow({ id: "si-partial", payments: [{ amount: 5000 }] }),
          makeSupplierInvoiceRow({ id: "si-paid", payments: [{ amount: 9500 }] }),
          makeSupplierInvoiceRow({ id: "si-unpaid", payments: [] }),
          makeSupplierInvoiceRow({ id: "si-pending", status: "PENDING_REVIEW", supplierConfirmedTotalAmount: null, confirmedTotalAmount: null, payments: [] }),
        ]),
      },
      supplierProfile: {
        findMany: vi.fn(async () => [{ id: "sup-1", companyName: "Apex Steel Works" }]),
      },
    };

    const service = new SupplierInvoicesService(prisma);
    const partial = await service.previewBulkExport({
      supplierId: "sup-1",
      dateFrom: "2026-12-01",
      dateTo: "2026-12-03",
      settlementStatus: "PARTIALLY_PAID",
    });

    expect(partial.count).toBe(1);
    expect(partial.invoices[0].id).toBe("si-partial");
    expect(partial.invoices[0].settlementStatus).toBe("PARTIALLY_PAID");
    expect(partial.totalPayable).toBe(9500);
    expect(partial.totalPaid).toBe(5000);

    expect(prisma.supplierInvoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          supplierId: "sup-1",
          OR: [
            { supplierInvoiceDate: expect.objectContaining({ not: null }) },
            { supplierInvoiceDate: null, uploadedAt: expect.any(Object) },
          ],
        }),
      })
    );
  });

  it("preserves original uploaded file bytes in the exported ZIP archive", async () => {
    const rawPdf = Buffer.from("%PDF-1.4\nOriginal Supplier Upload Bytes\n%%EOF", "utf8");
    const prisma: any = {
      supplierInvoice: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([makeSupplierInvoiceRow({ id: "si-1", payments: [{ amount: 9500 }] })])
          .mockResolvedValueOnce([
            {
              id: "si-1",
              fileData: rawPdf,
              fileName: "tax-inv-42.pdf",
              supplierInvoiceNumber: "SUP-42",
              order: { enquiryId: "EQ/2612/00001", orderNumber: "OD/2612/00001" },
              supplier: { companyName: "Apex Steel Works" },
            },
          ]),
      },
    };

    const service = new SupplierInvoicesService(prisma);
    const { buffer, fileName } = await service.exportBulkZip({ settlementStatus: "PAID" });

    expect(fileName).toBe("buildohub-supplier-invoices-all_till_date.zip");
    const method = buffer.readUInt16LE(8);
    const compSize = buffer.readUInt32LE(18);
    const nameLen = buffer.readUInt16LE(26);
    const extraLen = buffer.readUInt16LE(28);
    const entryName = buffer.subarray(30, 30 + nameLen).toString("utf8");
    const payload = buffer.subarray(30 + nameLen + extraLen, 30 + nameLen + extraLen + compSize);
    const unzipped = method === 0 ? payload : inflateRawSync(payload);

    expect(entryName).toBe("Apex_Steel_Works_SUP-42_tax-inv-42.pdf");
    expect(unzipped.equals(rawPdf)).toBe(true);
  });
});
