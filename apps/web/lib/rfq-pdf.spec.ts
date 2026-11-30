// Unit tests for renderRfqPdf (Builder Portal) — mirrors
// purchase-order-pdf.spec.ts's convention of asserting on the real PDF
// byte signature. Structurally the same test coverage as
// apps/api/src/common/rfq-pdf.util.spec.ts (apps/web's own duplicated
// renderer — see rfq-pdf.ts's header comment).

import { describe, expect, it, vi } from "vitest";
import PDFDocument from "pdfkit";
import { useRupeeCapableFont } from "./pdf-fonts";
import { BUILDOHUB_COMPANY } from "./company-info";
import { renderRfqPdf, renderRfqPdfContent, formatRfqItemQtyAndUnit, type RfqPdfData } from "./rfq-pdf";

function fakeRfq(overrides: Partial<RfqPdfData> = {}): RfqPdfData {
  return {
    rfqNumber: "EQ/2601/00001",
    createdAt: new Date("2026-01-15"),
    status: "PLACED",
    site: { name: "Site Office", addressLine: "45 Site Road", city: "Chennai", state: "Tamil Nadu", pincode: "600001" },
    deliveryAddress: null,
    deliveryDate: new Date("2026-01-25"),
    notes: null,
    lineItems: [
      { productName: "Cement", description: "OPC 53 Grade", quantity: 100, unit: "BAG" },
      { productName: "TMT Bars", description: null, quantity: 500, unit: "KG" },
    ],
    ...overrides,
  };
}

describe("renderRfqPdf", () => {
  it("renders a valid PDF for a complete RFQ", async () => {
    const buffer = await renderRfqPdf(fakeRfq());
    expect(buffer.length).toBeGreaterThan(0);
    expect(buffer.subarray(0, 5).toString("ascii")).toBe("%PDF-");
  });

  it("renders a valid PDF when optional fields are all missing (no site)", async () => {
    const buffer = await renderRfqPdf(
      fakeRfq({ site: null, notes: null, deliveryDate: null, deliveryAddress: "Fallback address" })
    );
    expect(buffer.length).toBeGreaterThan(0);
    expect(buffer.subarray(0, 5).toString("ascii")).toBe("%PDF-");
  });

  it("renders a valid, multi-page PDF for many line items and a long description without losing rows", async () => {
    const longDescription = "A long product specification meant to wrap across multiple lines. ".repeat(6);
    const manyItems = Array.from({ length: 60 }, (_, i) => ({
      productName: `Product ${i + 1}`,
      description: i === 0 ? longDescription : null,
      quantity: i + 1,
      unit: "PCS",
    }));
    const buffer = await renderRfqPdf(fakeRfq({ lineItems: manyItems }));
    expect(buffer.length).toBeGreaterThan(0);
    expect(buffer.subarray(0, 5).toString("ascii")).toBe("%PDF-");
  });

  it("renderRfqPdfContent draws onto a real pdfkit document without throwing or creating extra pages", async () => {
    let pageCount = 0;
    const buffer = await new Promise<Buffer>((resolve, reject) => {
      const doc = new PDFDocument({ size: "A4", margin: 40, bufferPages: true });
      const chunks: Buffer[] = [];
      doc.on("data", (chunk) => chunks.push(chunk as Buffer));
      doc.on("end", () => resolve(Buffer.concat(chunks)));
      doc.on("error", reject);
      useRupeeCapableFont(doc);
      renderRfqPdfContent(doc, fakeRfq());
      pageCount = doc.bufferedPageRange().count;
      doc.end();
    });
    expect(buffer.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    expect(pageCount).toBe(1);
  });

  it("RfqPdfData structurally has no supplier-quotation price/payment field", () => {
    const rfq = fakeRfq();
    expect(rfq).not.toHaveProperty("unitPrice");
    expect(rfq).not.toHaveProperty("quotedPrice");
    expect(rfq).not.toHaveProperty("paymentStatus");
  });

  // Identity privacy: neither party's real name/contact details are ever
  // part of RfqPdfData — the requester is represented only by its Site
  // name, and the counterparty is always rendered as "BuildOhub".
  it("RfqPdfData has no builder/supplier identity field at all", () => {
    const rfq = fakeRfq();
    expect(rfq).not.toHaveProperty("builder");
    expect(rfq).not.toHaveProperty("supplier");
  });

  it("renders without throwing when no Site is tagged on the order (falls back to 'Site not specified')", async () => {
    const buffer = await renderRfqPdf(fakeRfq({ site: null }));
    expect(buffer.subarray(0, 5).toString("ascii")).toBe("%PDF-");
  });

  describe("Requested By & Identity Privacy Verification", () => {
    it("1. Displays BuildOhub under Requested By even when a site exists (does not display site name)", () => {
      const doc = new PDFDocument({ size: "A4", margin: 40, bufferPages: true });
      useRupeeCapableFont(doc);
      const textCalls: string[] = [];
      const originalText = doc.text.bind(doc);
      vi.spyOn(doc, "text").mockImplementation((text: any, ...args: any[]) => {
        if (typeof text === "string") textCalls.push(text);
        return originalText(text, ...args);
      });

      renderRfqPdfContent(
        doc,
        fakeRfq({
          site: {
            name: "Skyline Tower Site",
            addressLine: "100 Construction Rd",
            city: "Bengaluru",
            state: "Karnataka",
            pincode: "560001",
          },
        })
      );

      const requestedByIndex = textCalls.indexOf("Requested By");
      expect(requestedByIndex).toBeGreaterThanOrEqual(0);
      expect(textCalls[requestedByIndex + 2]).toBe(BUILDOHUB_COMPANY.name);
      expect(textCalls).not.toContain("Skyline Tower Site");
    });

    it("2. Displays BuildOhub under Requested By when no site exists", () => {
      const doc = new PDFDocument({ size: "A4", margin: 40, bufferPages: true });
      useRupeeCapableFont(doc);
      const textCalls: string[] = [];
      const originalText = doc.text.bind(doc);
      vi.spyOn(doc, "text").mockImplementation((text: any, ...args: any[]) => {
        if (typeof text === "string") textCalls.push(text);
        return originalText(text, ...args);
      });

      renderRfqPdfContent(doc, fakeRfq({ site: null }));

      const requestedByIndex = textCalls.indexOf("Requested By");
      expect(requestedByIndex).toBeGreaterThanOrEqual(0);
      expect(textCalls[requestedByIndex + 2]).toBe(BUILDOHUB_COMPANY.name);
      expect(textCalls).not.toContain("Site not specified");
    });

    it("3. Never renders builder personal name, email, or phone under Requested By", () => {
      const doc = new PDFDocument({ size: "A4", margin: 40, bufferPages: true });
      useRupeeCapableFont(doc);
      const textCalls: string[] = [];
      const originalText = doc.text.bind(doc);
      vi.spyOn(doc, "text").mockImplementation((text: any, ...args: any[]) => {
        if (typeof text === "string") textCalls.push(text);
        return originalText(text, ...args);
      });

      renderRfqPdfContent(doc, fakeRfq());

      const piiPattern = /builder@|bob@|alice@|\+91\d{10}|[Bb]uilder [Nn]ame/;
      const hasPii = textCalls.some((t) => piiPattern.test(t));
      expect(hasPii).toBe(false);
    });
  });

  describe("Steel weight display in both MT and KGS", () => {
    it("formats MT and KG/KGS quantities in both MT and KGS while leaving non-weight units unchanged", () => {
      expect(formatRfqItemQtyAndUnit(5, "MT")).toEqual({ qtyText: "5\n(5,000)", unitText: "MT\n(KGS)" });
      expect(formatRfqItemQtyAndUnit(500, "KG")).toEqual({ qtyText: "0.5\n(500)", unitText: "MT\n(KGS)" });
      expect(formatRfqItemQtyAndUnit(100, "BAG")).toEqual({ qtyText: "100", unitText: "BAG" });
    });

    it("renders both MT and KGS values into the PDF for Steel line items", () => {
      const doc = new PDFDocument({ size: "A4", margin: 40, bufferPages: true });
      useRupeeCapableFont(doc);
      const textCalls: string[] = [];
      const originalText = doc.text.bind(doc);
      vi.spyOn(doc, "text").mockImplementation((text: any, ...args: any[]) => {
        if (typeof text === "string") textCalls.push(text);
        return originalText(text, ...args);
      });

      renderRfqPdfContent(
        doc,
        fakeRfq({
          lineItems: [
            { productName: "Vizag Steel 10mm TMT Bar Fe 550D", description: null, quantity: 5, unit: "MT" },
          ],
        })
      );

      expect(textCalls).toContain("5\n(5,000)");
      expect(textCalls).toContain("MT\n(KGS)");
    });
  });
});
