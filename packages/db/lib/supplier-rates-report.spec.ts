import { describe, expect, it } from "vitest";
import {
  buildSupplierRatesReportData,
  createReportEntityLabelResolver,
  formatSupplierRatesCsv,
  parseSelectedOrderIdsParam,
  type SupplierRatesOrderSource,
} from "./supplier-rates-report";

function makeOrder(overrides: Partial<SupplierRatesOrderSource> = {}): SupplierRatesOrderSource {
  return {
    id: "ord-1",
    enquiryId: "EQ/2609/00009",
    orderNumber: null,
    status: "PROCESSING",
    createdAt: "2026-12-07T06:00:00.000Z",
    selectedSupplierId: "sup-1",
    selectedQuoteId: "q-1b",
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
          { supplierId: "sup-1", unitPrice: "65000", status: "ACCEPTED", supplier: { companyName: "Pioneer Steel" } },
          { supplierId: "sup-2", unitPrice: "64500", status: "DECLINED", supplier: { companyName: "Ramesh Iron and Steel" } },
          { supplierId: "sup-3", unitPrice: "66000", status: "DECLINED", supplier: { companyName: "Dheeran Steel" } },
        ],
        supplierQuotes: [
          {
            id: "q-1a",
            supplierId: "sup-1",
            lineItemId: "item-1",
            unitPrice: "63000",
            buyerUnitPrice: "63500",
            status: "REJECTED",
            createdAt: "2026-12-07T06:10:00.000Z",
            supplier: { id: "sup-1", companyName: "Pioneer Steel" },
          },
          {
            id: "q-1b",
            supplierId: "sup-1",
            lineItemId: "item-1",
            unitPrice: "62500",
            buyerUnitPrice: "63500",
            freightCharges: "500",
            status: "SENT_TO_BUYER",
            leadTimeDays: 2,
            createdAt: "2026-12-07T06:20:00.000Z",
            supplier: { id: "sup-1", companyName: "Pioneer Steel" },
          },
          {
            id: "q-2",
            supplierId: "sup-2",
            lineItemId: "item-1",
            unitPrice: "62900",
            buyerUnitPrice: "62900",
            status: "REJECTED",
            createdAt: "2026-12-07T06:15:00.000Z",
            supplier: { id: "sup-2", companyName: "Ramesh Iron and Steel" },
          },
        ],
      },
    ],
    ...overrides,
  };
}

describe("parseSelectedOrderIdsParam", () => {
  it("returns null when param is absent, empty array when blank, and deduplicated ids otherwise", () => {
    expect(parseSelectedOrderIdsParam(undefined)).toBeNull();
    expect(parseSelectedOrderIdsParam(null)).toBeNull();
    expect(parseSelectedOrderIdsParam("  ")).toEqual([]);
    expect(parseSelectedOrderIdsParam("ord-1, ord-2, ord-1")).toEqual(["ord-1", "ord-2"]);
  });
});

describe("createReportEntityLabelResolver", () => {
  it("maps repeated entities consistently when enabled and returns real names when disabled", () => {
    const masked = createReportEntityLabelResolver("Supplier", true);
    expect(masked("Pioneer Steel", "sup-1")).toBe("Supplier 1");
    expect(masked("Ramesh Steel", "sup-2")).toBe("Supplier 2");
    expect(masked("Pioneer Steel", "sup-1")).toBe("Supplier 1");

    const unmasked = createReportEntityLabelResolver("Buyer", false);
    expect(unmasked("Plumeria Infra", "buyer-1")).toBe("Plumeria Infra");
  });
});

describe("buildSupplierRatesReportData", () => {
  it("deduplicates quote revisions per supplier, sorts lowest rate first, and marks selected supplier", () => {
    const result = buildSupplierRatesReportData([makeOrder()]);

    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({
      orderRef: "EQ/2609/00009",
      buyerName: "Plumeria Infra",
      supplierName: "Pioneer Steel",
      supplierUnitPrice: 62500,
      buyerUnitPrice: 63500,
      extraCharges: 500,
      supplierLineTotal: 125000,
      isSelected: true,
      rateSource: "QUOTED",
      leadTimeDays: 2,
    });
    expect(result.rows[1]).toMatchObject({
      supplierName: "Ramesh Iron and Steel",
      supplierUnitPrice: 62900,
      isSelected: false,
      rateSource: "QUOTED",
    });
  });

  it("masks supplier names and/or buyer names independently while preserving order selection", () => {
    const orders = [
      makeOrder({ id: "ord-1", orderNumber: "OD/2608/00001" }),
      makeOrder({
        id: "ord-2",
        enquiryId: "EQ/2609/00010",
        userId: "buyer-2",
        user: { id: "buyer-2", name: "Acme Constructions" },
      }),
    ];

    const maskedBoth = buildSupplierRatesReportData(orders, {
      maskSupplier: true,
      maskBuyer: true,
      selectedOrderIds: ["ord-2"],
    });

    expect(maskedBoth.orders).toHaveLength(2);
    expect(maskedBoth.orders[0].buyerName).toBe("Buyer 1");
    expect(maskedBoth.orders[1].buyerName).toBe("Buyer 2");
    expect(maskedBoth.summary.selectedOrdersCount).toBe(1);
    expect(maskedBoth.rows.every((r) => r.orderId === "ord-2")).toBe(true);
    expect(maskedBoth.rows.every((r) => r.buyerName === "Buyer 2")).toBe(true);
    expect(maskedBoth.rows.map((r) => r.supplierName)).toEqual(["Supplier 1", "Supplier 2"]);
  });

  it("includes non-quoting candidate catalog rates only when includeCandidateRates is enabled", () => {
    const withCandidates = buildSupplierRatesReportData([makeOrder()], {
      includeCandidateRates: true,
    });

    expect(withCandidates.rows).toHaveLength(3);
    expect(withCandidates.rows[2]).toMatchObject({
      supplierName: "Dheeran Steel",
      supplierUnitPrice: 66000,
      rateSource: "CATALOG",
      isSelected: false,
    });
  });

  it("falls back to confirmed order rate when an item has no SupplierQuote rows", () => {
    const directOrder = makeOrder({
      items: [
        {
          id: "item-direct",
          productId: "prod-1",
          supplierId: "sup-1",
          quantity: 3,
          unitPrice: "65000",
          supplierUnitPrice: "64000",
          product: { id: "prod-1", name: "Vizag Steel 8mm TMT Bar Fe 500/550D", unit: "MT" },
          supplier: { id: "sup-1", companyName: "Pioneer Steel" },
          candidates: [],
          supplierQuotes: [],
        },
      ],
    });

    const result = buildSupplierRatesReportData([directOrder]);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      rateSource: "CONFIRMED",
      supplierUnitPrice: 64000,
      buyerUnitPrice: 65000,
      supplierLineTotal: 192000,
      isSelected: true,
    });
  });

  it("returns zero rows when selectedOrderIds is explicitly empty", () => {
    const result = buildSupplierRatesReportData([makeOrder()], { selectedOrderIds: [] });
    expect(result.orders).toHaveLength(1);
    expect(result.rows).toHaveLength(0);
    expect(result.summary.selectedOrdersCount).toBe(0);
  });
});

describe("formatSupplierRatesCsv", () => {
  it("produces UTF-8 BOM CSV with masked or unmasked columns cleanly escaped", () => {
    const report = buildSupplierRatesReportData([makeOrder()], {
      maskSupplier: true,
      maskBuyer: false,
    });
    const csv = formatSupplierRatesCsv(report.rows);

    expect(csv.startsWith("\uFEFFOrder Ref,Order Date,Order Status,Buyer Name")).toBe(true);
    expect(csv).toContain("Plumeria Infra");
    expect(csv).toContain("Supplier 1");
    expect(csv).not.toContain("Pioneer Steel");
    expect(csv).toContain("62500.00");
  });
});

