import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildOrderMarginReportData,
  formatOrderMarginsCsv,
  type OrderMarginSourceRecord,
} from "./order-margin-report";

describe("order-margin-report helpers", () => {
  it("uses actual Invoice vs SupplierInvoice supplierConfirmed totals when invoiced", () => {
    const order: OrderMarginSourceRecord = {
      id: "ord-invoiced",
      enquiryId: "EQ/2609/00012",
      status: "DELIVERED",
      createdAt: new Date("2026-12-20T08:00:00Z"),
      userId: "buyer-1",
      user: { id: "buyer-1", name: "Plumeria Infra" },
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
        supplierInvoiceNumber: "SUP-99",
        confirmedTaxableValue: "219775.00",
        confirmedTaxAmount: "39559.50",
        confirmedTotalAmount: "259334.50",
        supplierConfirmedTaxableValue: "218441.00",
        supplierConfirmedTaxAmount: "39319.38",
        supplierConfirmedTotalAmount: "257760.00",
      },
    };

    const report = buildOrderMarginReportData([order]);
    const row = report.rows[0];
    assert.equal(row.marginSource, "ACTUAL");
    assert.equal(row.usesLegacySupplierFallback, false);
    assert.equal(row.buyerExclGst, 222843);
    assert.equal(row.supplierExclGst, 218441);
    assert.equal(row.marginExclGst, 4402);
    assert.equal(row.marginPctExclGst, 1.98);
    assert.equal(row.buyerGst, 40111.74);
    assert.equal(row.supplierGst, 39319.38);
    assert.equal(row.gstDelta, 792.36);
    assert.equal(row.buyerInclGst, 262955);
    assert.equal(row.supplierInclGst, 257760);
    assert.equal(row.marginInclGst, 5195);
    assert.equal(row.marginPctInclGst, 1.98);
  });

  it("falls back cleanly to confirmed* fields for legacy SupplierInvoice rows", () => {
    const legacy: OrderMarginSourceRecord = {
      id: "ord-legacy",
      enquiryId: "EQ/2608/00002",
      status: "DELIVERED",
      createdAt: "2026-11-10T00:00:00Z",
      userId: "buyer-2",
      user: { name: "Alpha Builders" },
      selectedSupplier: { id: "sup-2", companyName: "Ramesh Steel" },
      totalAmount: "516882.85",
      items: [],
      invoice: {
        id: "inv-2",
        invoiceNumber: "IN/2608/00002",
        status: "GENERATED",
        subtotal: "513675.08",
        taxableValue: "521575.08",
        taxAmount: "93883.52",
        totalAmount: "615459.00",
      },
      supplierInvoice: {
        id: "si-2",
        status: "CONFIRMED",
        confirmedTaxableValue: "514472.80",
        confirmedTaxAmount: "92605.10",
        confirmedTotalAmount: "607077.90",
        supplierConfirmedTaxableValue: null,
        supplierConfirmedTaxAmount: null,
        supplierConfirmedTotalAmount: null,
      },
    };

    const report = buildOrderMarginReportData([legacy]);
    const row = report.rows[0];
    assert.equal(row.marginSource, "ACTUAL");
    assert.equal(row.usesLegacySupplierFallback, true);
    assert.equal(row.marginExclGst, 7102.28);
    assert.equal(row.marginInclGst, 8381.1);
  });

  it("estimates excl. and incl. GST margins from Order snapshot before invoicing", () => {
    const estimated: OrderMarginSourceRecord = {
      id: "ord-est",
      enquiryId: "EQ/2609/00013",
      status: "PROCESSING",
      createdAt: "2026-12-28T00:00:00Z",
      userId: "buyer-1",
      user: { name: "Plumeria Infra" },
      selectedSupplier: { id: "sup-1", companyName: "Pioneer Steel" },
      totalAmount: "331774.70",
      taxAmount: "60817.44",
      finalPayableAmount: "398692.14",
      freightCharges: "4500.00",
      loadingCharges: "1600.00",
      unloadingCharges: "0.00",
      otherCharges: "0.00",
      items: [
        {
          id: "i-1",
          quantity: 1,
          unitPrice: "331774.70",
          supplierUnitPrice: "326386.50",
          taxRatePercent: "18",
        },
      ],
      invoice: null,
      supplierInvoice: null,
    };

    const report = buildOrderMarginReportData([estimated]);
    const row = report.rows[0];
    assert.equal(row.marginSource, "ESTIMATED");
    assert.equal(row.buyerExclGst, 337874.7);
    assert.equal(row.supplierExclGst, 332486.5);
    assert.equal(row.marginExclGst, 5388.2);
    assert.equal(row.marginPctExclGst, 1.59);
    assert.equal(row.marginInclGst, 6358.08);
    assert.equal(row.gstDelta, 969.88);
  });

  it("leaves GST and incl. GST margins null when order lacks tax snapshot, and masks names in CSV", () => {
    const noTax: OrderMarginSourceRecord = {
      id: "ord-notax",
      enquiryId: "EQ/2609/00011",
      status: "CANCELLED",
      createdAt: "2026-12-19T00:00:00Z",
      userId: "buyer-9",
      user: { name: "Secret Buyer" },
      selectedSupplier: { id: "sup-9", companyName: "Secret Supplier" },
      totalAmount: "100000.00",
      taxAmount: null,
      finalPayableAmount: null,
      items: [{ id: "i-1", quantity: 10, unitPrice: "10000", supplierUnitPrice: "9500" }],
      invoice: null,
      supplierInvoice: null,
    };

    const report = buildOrderMarginReportData([noTax], { maskBuyer: true, maskSupplier: true });
    const row = report.rows[0];
    assert.equal(row.marginExclGst, 5000);
    assert.equal(row.buyerInclGst, null);
    assert.equal(row.marginInclGst, null);
    assert.equal(row.buyerName, "Buyer 1");
    assert.equal(row.supplierName, "Supplier 1");

    const csv = formatOrderMarginsCsv(report);
    assert.ok(csv.startsWith("\uFEFF"));
    assert.ok(csv.includes("Buyer 1"));
    assert.ok(csv.includes("Supplier 1"));
    assert.ok(!csv.includes("Secret Buyer"));
    assert.ok(csv.includes("TOTAL (1 orders)"));
  });
});

