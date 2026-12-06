// Regression test for the "/rfqs is empty even though Pending Enquiries
// shows data" bug: getSupplierRfqs (lib/supplier-data.ts) must surface both
// real QuickRequest rows AND PLACED order enquiries for this supplier, since
// no current builder-facing flow creates QuickRequest rows (see comment on
// getSupplierRfqs). Mocks @matsrc/db so no real database is touched.

import { describe, it, expect, vi, beforeEach } from "vitest";

const { quickRequestRows, orderItemRows } = vi.hoisted(() => {
  return {
    quickRequestRows: [] as any[],
    orderItemRows: [] as any[],
  };
});

vi.mock("@matsrc/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@matsrc/db")>();
  return {
    ...actual,
    prisma: {
      // ensureSupplierContext (called internally by getSupplierRfqs) looks
      // this up first — always resolve to a supplier that already has a
      // SupplierProfile so the create-profile branch never runs.
      user: {
        findUniqueOrThrow: vi.fn(() =>
          Promise.resolve({
            id: "user-1",
            name: "Acme",
            email: "supplier@example.com",
            phone: null,
            whatsappNumber: null,
            kycStatus: "APPROVED",
            supplierProfile: { id: "supplier-1", companyName: "Acme", bisLicenceNo: null, region: null },
          })
        ),
      },
      quickRequest: {
        findMany: vi.fn(() => Promise.resolve(quickRequestRows)),
      },
      orderItem: {
        findMany: vi.fn(() => Promise.resolve(orderItemRows)),
      },
    },
    // supplier-data.ts imports this at module load time — not exercised by
    // this test (no status transition occurs here), but must be present so
    // the mocked @matsrc/db module satisfies the real import.
    notifyCustomerOrderStatusChanged: vi.fn(() => Promise.resolve()),
  };
});

vi.mock("./notify", () => ({
  notifyBuilderOrderStatusUpdate: vi.fn(() => Promise.resolve()),
}));

vi.mock("./twilio-whatsapp", () => ({
  sendWhatsAppMessage: vi.fn(() => Promise.resolve({})),
}));

import { getSupplierRfqs } from "./supplier-data";

beforeEach(() => {
  quickRequestRows.length = 0;
  orderItemRows.length = 0;
});

describe("getSupplierRfqs", () => {
  it("returns real QuickRequest RFQs tagged source: RFQ", async () => {
    quickRequestRows.push({
      id: "rfq-1",
      materialName: "TMT Bar",
      quantity: "5 MT",
      pincode: "600001",
      createdAt: new Date("2026-01-01T00:00:00Z"),
      quotes: [],
    });

    const result = await getSupplierRfqs("supplier@example.com");
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ id: "rfq-1", source: "RFQ", material: "TMT Bar" });
  });

  it("falls back to PLACED order enquiries tagged source: ENQUIRY and exposes only pincode", async () => {
    orderItemRows.push({
      orderId: "order-1",
      quantity: 10,
      deliveryDate: null,
      product: { name: "OPC Cement", unit: "BAG" },
      order: { deliveryAddress: "Site A, Chennai", site: { pincode: "600001" }, deliveryDate: new Date("2026-02-01T00:00:00Z") },
    });

    const result = await getSupplierRfqs("supplier@example.com");
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: "order-1",
      source: "ENQUIRY",
      material: "OPC Cement",
      quantity: "10 BAG",
      pincode: "600001",
    });
  });

  it("merges both sources when both exist, never dropping either", async () => {
    quickRequestRows.push({
      id: "rfq-1",
      materialName: "TMT Bar",
      quantity: "5 MT",
      pincode: "600001",
      createdAt: new Date("2026-01-01T00:00:00Z"),
      quotes: [],
    });
    orderItemRows.push({
      orderId: "order-1",
      quantity: 10,
      deliveryDate: null,
      product: { name: "OPC Cement", unit: "BAG" },
      order: { deliveryAddress: "Site A, Chennai", deliveryDate: new Date("2026-02-01T00:00:00Z") },
    });

    const result = await getSupplierRfqs("supplier@example.com");
    const ids = result.map((r) => r.id);
    expect(ids).toContain("rfq-1");
    expect(ids).toContain("order-1");
    expect(result).toHaveLength(2);
  });

  it("returns an empty list (not an error) when neither source has data", async () => {
    const result = await getSupplierRfqs("supplier@example.com");
    expect(result).toEqual([]);
  });

  it("queries order items for candidate suppliers and formats enquiry cards with enquiryId", async () => {
    orderItemRows.push({
      orderId: "order-canonical-1",
      quantity: 25,
      deliveryDate: null,
      product: { name: "Vizag Steel 20mm TMT Bar Fe 500D", unit: "MT" },
      order: {
        id: "order-canonical-1",
        enquiryId: "EQ/2611/00042",
        deliveryAddress: "Site Construction Zone, Madurai",
        deliveryDate: new Date("2026-03-01T00:00:00Z"),
      },
      supplierQuotes: [
        {
          unitPrice: 52000,
          validUntil: new Date("2026-03-02T00:00:00Z"),
        },
      ],
    });

    const result = await getSupplierRfqs("supplier@example.com");
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: "order-canonical-1",
      enquiryId: "EQ/2611/00042",
      material: "Vizag Steel 20mm TMT Bar Fe 500D",
      quantity: "25 MT",
      pincode: "Not specified",
      latestQuote: {
        price: "52000",
        validUntil: "2026-03-02T00:00:00.000Z",
      },
      hasSubmittedQuote: true,
      source: "ENQUIRY",
    });
  });

  it("omits single-item latestQuote price for multi-item enquiries while marking hasSubmittedQuote", async () => {
    orderItemRows.push(
      {
        orderId: "order-multi-1",
        quantity: 5,
        deliveryDate: null,
        product: { name: "TMT Bar 10mm", unit: "MT" },
        order: {
          id: "order-multi-1",
          enquiryId: "EQ/2612/00001",
          deliveryAddress: "Site Multi, Chennai",
          deliveryDate: new Date("2026-03-01T00:00:00Z"),
        },
        supplierQuotes: [{ unitPrice: 74000, validUntil: null }],
      },
      {
        orderId: "order-multi-1",
        quantity: 2,
        deliveryDate: null,
        product: { name: "Binding Wire", unit: "KGS" },
        order: {
          id: "order-multi-1",
          enquiryId: "EQ/2612/00001",
          deliveryAddress: "Site Multi, Chennai",
          deliveryDate: new Date("2026-03-01T00:00:00Z"),
        },
        supplierQuotes: [{ unitPrice: 92, validUntil: null }],
      }
    );

    const result = await getSupplierRfqs("supplier@example.com");
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: "order-multi-1",
      material: "TMT Bar 10mm (+1 more)",
      quantity: "2 materials",
      latestQuote: null,
      hasSubmittedQuote: true,
      source: "ENQUIRY",
    });
  });
});
