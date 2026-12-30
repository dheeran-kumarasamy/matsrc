import { describe, expect, it, vi } from "vitest";
import PDFDocument from "pdfkit";
import { renderSiteReceiptSheetPdf } from "./site-receipt-sheet-pdf.util";
import type { SiteReceiptSheetData } from "./site-receipt-sheet-dto";

describe("renderSiteReceiptSheetPdf (apps/api Delivery Challan)", () => {
  const sampleData: SiteReceiptSheetData = {
    documentTitle: "Delivery Challan",
    receiptSheetNumber: "DC/2608/00002",
    invoiceNumber: "IN/2608/00002",
    invoiceDate: new Date("2026-11-20"),
    generatedDate: new Date("2026-11-21"),
    supplierName: "Pioneer Steel Trading Co",
    buyerName: "Apex Infrastructure Private Limited",
    buyerAddress: "123 Anna Salai, Chennai, Tamil Nadu, 600002",
    siteName: "Coimbatore Metro Project",
    siteAddress: "Sugunapuram, Kuniyamuthur, Coimbatore, Tamil Nadu, 641008",
    orderReference: "EQ/2608/00002",
    buyerPoNumber: "PO-7788",
    items: [
      {
        slNo: 1,
        productName: "TMT Fe 550D Rebars 12mm",
        description: "12m Primary TMT bars",
        specification: "HSN: 7214",
        unit: "MT",
        invoiceQuantity: 5.5,
      },
    ],
  };

  it("1. Generates a valid PDF buffer starting with %PDF-", async () => {
    const buffer = await renderSiteReceiptSheetPdf(sampleData);
    expect(buffer).toBeInstanceOf(Buffer);
    expect(buffer.length).toBeGreaterThan(0);
    expect(buffer.subarray(0, 5).toString("ascii")).toBe("%PDF-");
  });

  it("2. Verifies Delivery Challan header, buyer details, and lack of checklist/signatures", async () => {
    const textRendered: string[] = [];
    const originalText = PDFDocument.prototype.text;
    const textSpy = vi.spyOn(PDFDocument.prototype, "text").mockImplementation(function (
      this: any,
      text: any,
      ...args: any[]
    ) {
      if (typeof text === "string") {
        textRendered.push(text);
      }
      return originalText.apply(this, [text, ...args] as any);
    });

    try {
      await renderSiteReceiptSheetPdf(sampleData);
      const fullText = textRendered.join(" ");

      expect(textRendered).toContain("DELIVERY CHALLAN");
      expect(textRendered.some((t) => t === "DC/2608/00002")).toBe(true);
      expect(textRendered).toContain("BUYER DETAILS");
      expect(textRendered).toContain("DELIVERY SITE DETAILS");
      expect(textRendered).toContain("(5,500 KGS)");
      expect(textRendered).toContain("Total Weight");
      expect(textRendered).not.toContain("DELIVERY & REFERENCE");
      expect(fullText).not.toContain("9487944167");
      expect(fullText).not.toContain("VERIFIED & RECEIVED BY (SITE ENGINEER)");
      expect(fullText).not.toContain("MATERIAL VERIFICATION & INSPECTION CHECKLIST");
      expect(fullText).not.toContain("₹");
    } finally {
      textSpy.mockRestore();
    }
  });

  it("3. Shows KGS in brackets for tonne items and exact total weight in tonnes and KGS (including historical precision)", async () => {
    const textRendered: string[] = [];
    const originalText = PDFDocument.prototype.text;
    const textSpy = vi.spyOn(PDFDocument.prototype, "text").mockImplementation(function (
      this: any,
      text: any,
      ...args: any[]
    ) {
      if (typeof text === "string") {
        textRendered.push(text);
      }
      return originalText.apply(this, [text, ...args] as any);
    });

    try {
      await renderSiteReceiptSheetPdf({
        ...sampleData,
        items: [
          { slNo: 1, productName: "Binding Wire", description: null, specification: "HSN: 6810", unit: "TON", invoiceQuantity: 0.05 },
          { slNo: 2, productName: "Vizag Steel 20mm", description: null, specification: "HSN: 7214", unit: "MT", invoiceQuantity: 0.18 },
          { slNo: 3, productName: "Vizag Steel 16mm", description: null, specification: "HSN: 7214", unit: "TON", invoiceQuantity: 0.38 },
          { slNo: 4, productName: "Vizag Steel 12mm", description: null, specification: "HSN: 7214", unit: "TON", invoiceQuantity: 0.84 },
          { slNo: 5, productName: "Vizag Steel 10mm", description: null, specification: "HSN: 7214", unit: "TON", invoiceQuantity: 1.56 },
          { slNo: 6, productName: "Vizag Steel 8mm", description: null, specification: "HSN: 7214", unit: "TON", invoiceQuantity: 0.45 },
        ],
      });

      expect(textRendered).toContain("(50 KGS)");
      expect(textRendered).toContain("(180 KGS)");
      expect(textRendered).toContain("(380 KGS)");
      expect(textRendered).toContain("(840 KGS)");
      expect(textRendered).toContain("(1,560 KGS)");
      expect(textRendered).toContain("(450 KGS)");
      expect(textRendered).toContain("Total Weight");
      expect(textRendered).toContain("3.46");
      expect(textRendered).toContain("(3,460 KGS)");
      expect(textRendered.some((t) => t.includes("3.460000"))).toBe(false);
    } finally {
      textSpy.mockRestore();
    }
  });
});
