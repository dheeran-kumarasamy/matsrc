import { inflateRawSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";

const resolveUserCtx = vi.fn(async () => ({ userId: "buyer-1", email: "buyer@example.com", name: "Acme Infra" }));
const getOrCreateBuilder = vi.fn(async () => ({ id: "buyer-1", email: "buyer@example.com", name: "Acme Infra" }));
const invoiceFindMany = vi.fn();
const siteFindMany = vi.fn(async () => [{ id: "site-1", name: "North Tower" }]);

vi.mock("@/lib/builder-db", () => ({
  resolveUserCtx: (...args: unknown[]) => resolveUserCtx(...(args as [])),
  getOrCreateBuilder: (...args: unknown[]) => getOrCreateBuilder(...(args as [])),
  prisma: {
    invoice: { findMany: (...args: unknown[]) => invoiceFindMany(...args) },
    site: { findMany: (...args: unknown[]) => siteFindMany(...(args as [])) },
  },
}));

const renderInvoicePdf = vi.fn(async (invoice: any) => Buffer.from(`%PDF-1.4\n${invoice.invoiceNumber}\n%%EOF`, "utf8"));
vi.mock("@/lib/invoice-pdf", () => ({
  renderInvoicePdf: (invoice: any) => renderInvoicePdf(invoice),
}));

import { GET } from "@/app/api/builder/invoices/export/route";

function makeInvoiceRow(overrides: Record<string, any> = {}) {
  return {
    id: "inv-1",
    invoiceNumber: "INV-2026-000001",
    invoiceDate: new Date("2026-12-02T10:00:00Z"),
    createdAt: new Date("2026-12-02T10:00:00Z"),
    updatedAt: new Date("2026-12-02T10:00:00Z"),
    generatedAt: new Date("2026-12-02T10:00:00Z"),
    status: "GENERATED",
    orderId: "ord-1",
    enquiryId: "EQ/2609/00001",
    builderId: "buyer-1",
    siteId: "site-1",
    subtotal: 1000,
    taxableValue: 1000,
    freightChargeAmount: 0,
    otherChargesAmount: 0,
    discountAmount: 0,
    roundingAdjustment: 0,
    taxAmount: 180,
    totalAmount: 1180,
    currency: "INR",
    paymentStatus: "PAID",
    order: { id: "ord-1", enquiryId: "EQ/2609/00001", orderNumber: "OD/2612/00001", paymentStatus: "PAID" },
    builder: { id: "buyer-1", name: "Acme Infra", email: "buyer@example.com" },
    site: { id: "site-1", name: "North Tower", addressLine: "Plot 1", city: "Chennai", state: "Tamil Nadu", pincode: "600001" },
    generatedBy: { id: "admin-1", name: "Admin", email: "admin@buildohub.in" },
    lineItems: [
      {
        id: "li-1",
        productName: "OPC 53 Cement",
        unit: "BAG",
        quantity: 2,
        unitPrice: 500,
        subtotal: 1000,
        taxRatePercent: 18,
        taxAmount: 180,
        total: 1180,
      },
    ],
    ...overrides,
  };
}

function unzipNames(zip: Buffer): string[] {
  const names: string[] = [];
  let offset = 0;
  while (offset + 4 <= zip.length && zip.readUInt32LE(offset) === 0x04034b50) {
    const method = zip.readUInt16LE(offset + 8);
    const compSize = zip.readUInt32LE(offset + 18);
    const nameLen = zip.readUInt16LE(offset + 26);
    const extraLen = zip.readUInt16LE(offset + 28);
    const name = zip.subarray(offset + 30, offset + 30 + nameLen).toString("utf8");
    const payload = zip.subarray(offset + 30 + nameLen + extraLen, offset + 30 + nameLen + extraLen + compSize);
    const content = method === 0 ? payload : inflateRawSync(payload);
    expect(content.toString("utf8")).toContain("%PDF-1.4");
    names.push(name);
    offset += 30 + nameLen + extraLen + compSize;
  }
  return names;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/builder/invoices/export", () => {
  it("returns preview metadata scoped strictly to the authenticated buyer and filters", async () => {
    invoiceFindMany.mockResolvedValue([makeInvoiceRow()]);

    const req = new Request(
      "https://buildohub.in/api/builder/invoices/export?preview=1&dateFrom=2026-12-01&dateTo=2026-12-07&siteId=site-1&paymentStatus=PAID"
    );
    const res = await GET(req);
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.count).toBe(1);
    expect(data.totalAmount).toBe(1180);
    expect(data.sites).toEqual([{ id: "site-1", name: "North Tower" }]);
    expect(invoiceFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          builderId: "buyer-1",
          status: "GENERATED",
          siteId: "site-1",
          order: { paymentStatus: "PAID" },
        }),
      })
    );
  });

  it("404s with a clear message when no invoices match", async () => {
    invoiceFindMany.mockResolvedValue([]);

    const res = await GET(new Request("https://buildohub.in/api/builder/invoices/export?dateFrom=2026-01-01"));

    expect(res.status).toBe(404);
  });

  it("returns a valid ZIP containing individual buyer PDFs", async () => {
    invoiceFindMany.mockResolvedValue([
      makeInvoiceRow({ id: "inv-1", invoiceNumber: "INV-2026-000001" }),
      makeInvoiceRow({ id: "inv-2", invoiceNumber: "INV-2026-000002" }),
    ]);

    const res = await GET(
      new Request("https://buildohub.in/api/builder/invoices/export?dateFrom=2026-12-01&dateTo=2026-12-07")
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/zip");
    expect(res.headers.get("Content-Disposition")).toBe('attachment; filename="buildohub-invoices-2026-12-01_to_2026-12-07.zip"');

    const zipBuf = Buffer.from(await res.arrayBuffer());
    expect(unzipNames(zipBuf)).toEqual(["INV-2026-000001.pdf", "INV-2026-000002.pdf"]);
  });

  it("rejects reversed date ranges with 400", async () => {
    const res = await GET(
      new Request("https://buildohub.in/api/builder/invoices/export?dateFrom=2026-12-10&dateTo=2026-12-01")
    );
    expect(res.status).toBe(400);
    expect(invoiceFindMany).not.toHaveBeenCalled();
  });
});
