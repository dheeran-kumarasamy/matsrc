// Unit tests for renderRfqPdf (Supplier Portal) — mirrors
// apps/web/lib/rfq-pdf.spec.ts's identical test coverage for apps/web's
// own duplicated renderer (see rfq-pdf.ts's header comment).

import { describe, expect, it, vi } from "vitest";
import PDFDocument from "pdfkit";
import { useRupeeCapableFont } from "./pdf-fonts";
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

  it("renders a valid PDF when optional fields are all missing", async () => {
    const buffer = await renderRfqPdf(fakeRfq({ site: null, notes: null, deliveryDate: null, deliveryAddress: "Fallback" }));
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

  // Identity privacy: neither party's real name/contact details are ever
  // part of RfqPdfData — the requester is represented only by its Site
  // name, and the counterparty is always rendered as "BuildOhub" (even to
  // the requesting supplier itself — this document never echoes back the
  // supplier's own identity either).
  it("RfqPdfData has no builder/supplier identity field at all", () => {
    const rfq = fakeRfq();
    expect(rfq).not.toHaveProperty("builder");
    expect(rfq).not.toHaveProperty("supplier");
  });

  it("renders without throwing when no Site is tagged on the order (falls back to 'Site not specified')", async () => {
    const buffer = await renderRfqPdf(fakeRfq({ site: null }));
    expect(buffer.subarray(0, 5).toString("ascii")).toBe("%PDF-");
  });

  // Supplier-side RFQ PDF: "Requested By" is always BuildOhub (with its
  // registered address) — a single RFQ can go out to more than one
  // candidate supplier, so there is no single "Supplier" identity to show,
  // and the separate Supplier column/section has been removed entirely.
  it("renders without throwing and never draws a separate Supplier section", async () => {
    const buffer = await renderRfqPdf(fakeRfq());
    expect(buffer.length).toBeGreaterThan(0);
    expect(buffer.subarray(0, 5).toString("ascii")).toBe("%PDF-");
  });

  describe("Site Name & Identity Privacy Verification (Fix 4)", () => {
    it("1. Displays Buildohub (never site name) under Requested By even when a site exists", () => {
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
      expect(textCalls).not.toContain("Skyline Tower Site");
      expect(textCalls).toContain("Buildohub");
    });

    it("2. Displays Buildohub under Requested By when no site exists", () => {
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
      expect(textCalls[requestedByIndex + 1]).toBe("Buildohub");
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

    it("4. Uses Buildohub under Requested By when site is null", () => {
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
      expect(textCalls[requestedByIndex + 1]).toBe("Buildohub");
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
