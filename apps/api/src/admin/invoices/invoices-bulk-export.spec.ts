import { inflateRawSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { InvoicesService } from "./invoices.service";

vi.mock("./invoice-pdf.util", () => ({
  renderInvoicePdf: vi.fn(async (invoice: any) => Buffer.from(`%PDF-1.4\n${invoice.invoiceNumber}\n%%EOF`, "utf8")),
}));

function makeInvoiceRow(overrides: Record<string, any> = {}) {
  return {
    id: "inv-1",
    invoiceNumber: "INV-2026-000010",
    invoiceDate: new Date("2026-12-04T09:00:00Z"),
    createdAt: new Date("2026-12-04T09:00:00Z"),
    updatedAt: new Date("2026-12-04T09:00:00Z"),
    generatedAt: new Date("2026-12-04T09:00:00Z"),
    status: "GENERATED",
    orderId: "ord-1",
    enquiryId: "EQ/2612/00010",
    builderId: "buyer-1",
    supplierId: "sup-1",
    subtotal: 2000,
    taxableValue: 2000,
    freightChargeAmount: 0,
    otherChargesAmount: 0,
    discountAmount: 0,
    roundingAdjustment: 0,
    taxAmount: 360,
    totalAmount: 2360,
    currency: "INR",
    paymentStatus: "PAID",
    order: { id: "ord-1", enquiryId: "EQ/2612/00010", orderNumber: "OD/2612/00010", paymentStatus: "PAID" },
    builder: { id: "buyer-1", name: "Rao Builders", tradeName: "Rao Builders Pvt Ltd", email: "rao@example.com" },
    supplier: { id: "sup-1", companyName: "Metro Cement" },
    site: { id: "site-1", name: "East Site", state: "Tamil Nadu", pincode: "600001" },
    generatedBy: { id: "admin-1", name: "Admin", email: "admin@buildohub.in" },
    lineItems: [
      {
        id: "li-1",
        productName: "Cement",
        unit: "BAG",
        quantity: 4,
        unitPrice: 500,
        subtotal: 2000,
        taxRatePercent: 18,
        taxAmount: 360,
        total: 2360,
      },
    ],
    ...overrides,
  };
}

describe("InvoicesService Admin Bulk Export", () => {
  it("applies buyer, supplier, date range, and paymentStatus filters on preview", async () => {
    const prisma: any = {
      invoice: {
        findMany: vi.fn(async () => [makeInvoiceRow()]),
      },
      user: {
        findMany: vi.fn(async () => [{ id: "buyer-1", tradeName: "Rao Builders Pvt Ltd", name: "Rao Builders", email: "rao@example.com" }]),
      },
      supplierProfile: {
        findMany: vi.fn(async () => [{ id: "sup-1", companyName: "Metro Cement" }]),
      },
    };

    const service = new InvoicesService(prisma);
    const preview = await service.previewAdminBulkExport({
      buyerId: "buyer-1",
      supplierId: "sup-1",
      dateFrom: "2026-12-01",
      dateTo: "2026-12-07",
      paymentStatus: "PAID",
    });

    expect(preview.count).toBe(1);
    expect(preview.totalAmount).toBe(2360);
    expect(preview.buyers).toEqual([{ id: "buyer-1", label: "Rao Builders Pvt Ltd" }]);
    expect(preview.suppliers).toEqual([{ id: "sup-1", label: "Metro Cement" }]);
    expect(prisma.invoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: "GENERATED",
          builderId: "buyer-1",
          supplierId: "sup-1",
          order: { paymentStatus: "PAID" },
        }),
      })
    );
  });

  it("packages matching buyer invoice PDFs into a valid ZIP archive", async () => {
    const prisma: any = {
      invoice: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([{ id: "inv-1" }])
          .mockResolvedValueOnce([makeInvoiceRow()]),
      },
    };

    const service = new InvoicesService(prisma);
    const { buffer, fileName } = await service.exportAdminBulkZip({ dateFrom: "2026-12-01" });

    expect(fileName).toBe("buildohub-buyer-invoices-from_2026-12-01.zip");
    expect(buffer.readUInt32LE(0)).toBe(0x04034b50);

    const method = buffer.readUInt16LE(8);
    const compSize = buffer.readUInt32LE(18);
    const nameLen = buffer.readUInt16LE(26);
    const extraLen = buffer.readUInt16LE(28);
    const entryName = buffer.subarray(30, 30 + nameLen).toString("utf8");
    const payload = buffer.subarray(30 + nameLen + extraLen, 30 + nameLen + extraLen + compSize);
    const content = (method === 0 ? payload : inflateRawSync(payload)).toString("utf8");

    expect(entryName).toBe("INV-2026-000010_Rao_Builders_Pvt_Ltd.pdf");
    expect(content).toContain("INV-2026-000010");
  });
});
