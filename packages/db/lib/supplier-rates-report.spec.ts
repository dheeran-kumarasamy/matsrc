import { describe, expect, it } from "vitest";
import {
  buildSupplierRatesReportData,
  createReportEntityLabelResolver,
  DEFAULT_SUPPLIER_RATES_FIELDS,
  formatSupplierRatesCsv,
  parseSelectedOrderIdsParam,
  parseSelectedReportFieldsParam,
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

describe("parseSelectedOrderIdsParam & parseSelectedReportFieldsParam", () => {
  it("parses orderIds accurately", () => {
    expect(parseSelectedOrderIdsParam(undefined)).toBeNull();
    expect(parseSelectedOrderIdsParam(null)).toBeNull();
    expect(parseSelectedOrderIdsParam("  ")).toEqual([]);
    expect(parseSelectedOrderIdsParam("ord-1, ord-2, ord-1")).toEqual(["ord-1", "ord-2"]);
  });

  it("parses custom report fields preserving canonical order and falling back to defaults", () => {
    expect(parseSelectedReportFieldsParam(undefined)).toEqual(DEFAULT_SUPPLIER_RATES_FIELDS);
    expect(parseSelectedReportFieldsParam("")).toEqual(DEFAULT_SUPPLIER_RATES_FIELDS);
    expect(parseSelectedReportFieldsParam("lowestRate,orderRef,supplierColumns,unknownKey")).toEqual([
      "orderRef",
      "supplierColumns",
      "lowestRate",
    ]);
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

describe("buildSupplierRatesReportData (side-by-side comparable matrix)", () => {
  it("produces one comparable matrix row per (order x product) with lowest, highest, spread, and winning supplier", () => {
    const result = buildSupplierRatesReportData([makeOrder()]);

    expect(result.rows).toHaveLength(1);
    expect(result.suppliers).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({
      orderRef: "EQ/2609/00009",
      buyerName: "Plumeria Infra",
      productName: "Vizag Steel 12mm TMT Bar Fe 500/550D",
      lowestRate: 62500,
      highestRate: 62900,
      rateSpread: 400,
      quotedCount: 2,
      winningSupplier: "Pioneer Steel",
      winningRate: 62500,
    });
    expect(result.rows[0].ratesBySupplier["sup-1"]).toMatchObject({
      supplierUnitPrice: 62500,
      isLowest: true,
      isSelected: true,
    });
    expect(result.rows[0].ratesBySupplier["sup-2"]).toMatchObject({
      supplierUnitPrice: 62900,
      isLowest: false,
      isSelected: false,
    });
  });

  it("masks supplier names and/or buyer names consistently across columns and selected orders", () => {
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
    expect(maskedBoth.rows).toHaveLength(1);
    expect(maskedBoth.rows[0].buyerName).toBe("Buyer 2");
    expect(maskedBoth.rows[0].winningSupplier).toBe("Supplier 1");
    expect(maskedBoth.suppliers.map((s) => s.supplierName)).toEqual(["Supplier 1", "Supplier 2"]);
  });

  it("includes non-quoting candidate catalog rates only when includeCandidateRates is enabled", () => {
    const withCandidates = buildSupplierRatesReportData([makeOrder()], {
      includeCandidateRates: true,
    });

    expect(withCandidates.suppliers).toHaveLength(3);
    expect(withCandidates.rows[0]).toMatchObject({
      lowestRate: 62500,
      highestRate: 66000,
      rateSpread: 3500,
      quotedCount: 3,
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
      lowestRate: 64000,
      highestRate: 64000,
      rateSpread: 0,
      winningRate: 64000,
      buyerRate: 65000,
    });
  });

  it("returns zero rows when selectedOrderIds is explicitly empty", () => {
    const result = buildSupplierRatesReportData([makeOrder()], { selectedOrderIds: [] });
    expect(result.orders).toHaveLength(1);
    expect(result.rows).toHaveLength(0);
    expect(result.summary.selectedOrdersCount).toBe(0);
  });
});

describe("formatSupplierRatesCsv (customizable columns + comparison matrix)", () => {
  it("exports only selected custom fields plus side-by-side masked supplier columns", () => {
    const fields = parseSelectedReportFieldsParam("orderRef,productName,supplierColumns,lowestRate,rateSpread");
    const report = buildSupplierRatesReportData([makeOrder()], {
      maskSupplier: true,
      maskBuyer: true,
      fields,
    });
    const csv = formatSupplierRatesCsv(report);
    const [headerLine, dataLine] = csv.split("\r\n");

    expect(headerLine).toBe(
      "\uFEFFOrder Ref,Product,Supplier 1 Rate (INR),Supplier 2 Rate (INR),Lowest Rate,Rate Spread"
    );
    expect(dataLine).toContain("62500.00 (Lowest, Selected)");
    expect(dataLine).toContain("62900.00");
    expect(dataLine).toContain("400.00");
    expect(csv).not.toContain("Buyer");
    expect(csv).not.toContain("Pioneer Steel");
  });

  it("buyer-delivered mode excludes REJECTED/PENDING quotes and candidates and uses buyerUnitPrice", () => {
    const order = makeOrder();
    // Add a PENDING_ADMIN_REVIEW quote from sup-3 to verify it is also excluded
    order.items[0].supplierQuotes!.push({
      id: "q-3",
      supplierId: "sup-3",
      lineItemId: "item-1",
      unitPrice: "61000",
      buyerUnitPrice: "62000",
      status: "PENDING_ADMIN_REVIEW",
      createdAt: "2026-12-07T06:18:00.000Z",
      supplier: { id: "sup-3", companyName: "Dheeran Steel" },
    });

    const report = buildSupplierRatesReportData([order], {
      reportMode: "buyer-delivered",
      includeCandidateRates: true,
    });

    expect(report.reportMode).toBe("buyer-delivered");
    // Only sup-1 (SENT_TO_BUYER) should be present; sup-2 (REJECTED) and sup-3 (PENDING_ADMIN_REVIEW) excluded
    expect(report.suppliers).toHaveLength(1);
    expect(report.suppliers[0].supplierId).toBe("sup-1");
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0]).toMatchObject({
      lowestRate: 63500,
      highestRate: 63500,
      rateSpread: 0,
      quotedCount: 1,
      winningSupplier: "Pioneer Steel",
      winningRate: 63500,
    });

    const csv = formatSupplierRatesCsv(report);
    expect(csv).toContain("63500.00 (Lowest, Selected)");
    expect(csv).not.toContain("Ramesh Iron and Steel");
    expect(csv).not.toContain("Dheeran Steel");
    expect(csv).not.toContain("62500.00");
    expect(csv).not.toContain("62900.00");
    expect(csv).not.toContain("61000.00");
  });
});
