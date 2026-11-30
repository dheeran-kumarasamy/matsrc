import PDFDocument from "pdfkit";
import { useRupeeCapableFont } from "src/common/pdf-fonts";
import { BUILDOHUB_COMPANY } from "src/common/company-info";

// Download RFQ as PDF — Admin, Supplier and Builder Portals.
//
// Renders a "Request for Quotation" document for a single Order (the
// authoritative RFQ record in this codebase — see the feature's Phase 1
// investigation report for why Order/OrderItem, not the legacy
// QuickRequest table, is the correct source). Built from a plain,
// pdfkit-free RfqPdfData shape so the same rendering logic is trivially
// unit-testable without parsing rendered PDF bytes, and so the three portal
// apps (apps/api/Admin, apps/web/Builder, apps/supplier/Supplier) can each
// build their own RfqPdfData from their own Prisma query shape and get an
// identical document.
//
// Deliberately NEVER includes: SupplierQuote-level pricing/notes, payment
// information, purchase-order data, or internal database ids — this is a
// pre-quotation REQUEST document, not a commercial/financial one. See the
// doc comment on `notes` below.
export type RfqPdfLineItem = {
  productName: string;
  description: string | null;
  quantity: number;
  unit: string;
};

export type RfqPdfData = {
  rfqNumber: string;
  createdAt: string | Date;
  status: string;
  // Identity privacy: neither party's real name/contact details are ever
  // part of this document — a builder must never learn which supplier(s)
  // were asked to quote, and a supplier must never learn the builder's
  // real identity. The requesting party is represented ONLY by its
  // construction Site name (never the builder's own name/email/phone),
  // and the counterparty is always rendered as "BuildOhub" (see
  // BUILDOHUB_COMPANY below) regardless of which real supplier/builder is
  // actually involved. There is deliberately no `builder`/`supplier`
  // identity field on this type at all, so no caller can accidentally
  // wire real contact details into the rendered document.
  site: {
    name: string;
    addressLine: string | null;
    city: string | null;
    state: string | null;
    pincode: string | null;
  } | null;
  deliveryAddress: string | null;
  deliveryDate: string | Date | null;
  // RFQ-level notes/terms, where the authoritative record actually has
  // them (e.g. legacy QuickRequest.notes). Deliberately NEVER populated
  // from SupplierQuote.notes — those are a specific supplier's own
  // quotation remarks, not a neutral RFQ-level note meant for every
  // recipient of this document.
  notes: string | null;
  lineItems: RfqPdfLineItem[];
};

const ACCENT = "#4A4A4A";
const TEXT = "#0f172a";
const MUTED = "#6B6B6B";
const BASE_FONT = "PDFBaseFont";

function formatDate(value: string | Date | null | undefined): string {
  if (!value) return "\u2014";
  return new Date(value).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

const TONNE_UNITS = new Set(["MT", "TON", "TONS", "TONNE", "TONNES", "METRIC TON", "METRIC TONS", "METRIC TONNE", "METRIC TONNES"]);
const KG_UNITS = new Set(["KG", "KGS", "KG.", "KGS.", "KILOGRAM", "KILOGRAMS"]);

function formatWeightQty(value: number): string {
  const rounded = Number(value.toFixed(4));
  return rounded.toLocaleString("en-IN", { maximumFractionDigits: 4 });
}

/**
 * Formats line-item quantity and unit for the RFQ PDF.
 * Weight-based items (MT / KGS) are displayed in both metric tonnes (MT)
 * and kilograms (KGS) for clarity across Steel/TMT enquiries.
 */
export function formatRfqItemQtyAndUnit(
  quantity: number,
  unit: string
): { qtyText: string; unitText: string } {
  if (!Number.isFinite(quantity)) {
    return { qtyText: String(quantity), unitText: unit };
  }
  const normalized = (unit || "").trim().toUpperCase();
  if (TONNE_UNITS.has(normalized)) {
    return {
      qtyText: `${formatWeightQty(quantity)}\n(${formatWeightQty(quantity * 1000)})`,
      unitText: "MT\n(KGS)",
    };
  }
  if (KG_UNITS.has(normalized)) {
    return {
      qtyText: `${formatWeightQty(quantity / 1000)}\n(${formatWeightQty(quantity)})`,
      unitText: "MT\n(KGS)",
    };
  }
  return { qtyText: String(quantity), unitText: unit };
}

function addressLines(party: {
  addressLine?: string | null;
  city?: string | null;
  state?: string | null;
  pincode?: string | null;
}): string {
  return [party.addressLine, [party.city, party.state].filter(Boolean).join(", "), party.pincode]
    .filter(Boolean)
    .join("\n");
}

/**
 * Renders the RFQ PDF body onto an already-created PDFDocument (caller
 * creates the doc, calls useRupeeCapableFont(doc), calls this, then
 * doc.end()s it) — mirrors renderInvoicePdf's/renderPoPdfContent's existing
 * split between "create+finish the document" (left to the caller/route)
 * and "draw the content" (this function), so it can be unit tested
 * directly against a real pdfkit document without a network round-trip.
 *
 * apps/api's pdf-fonts.ts registers only one weight (PDFBaseFont, no bold
 * variant) — emphasis here uses fontSize/fillColor only, mirroring
 * invoice-pdf.util.ts's own identical convention (that file never switches
 * to a bold font either).
 */
export function renderRfqPdfContent(doc: PDFKit.PDFDocument, data: RfqPdfData): void {
  const marginLeft = doc.page.margins.left;
  const pageBottom = doc.page.height - doc.page.margins.bottom;
  const contentWidth = doc.page.width - marginLeft - doc.page.margins.right;

  // ---- Header ---------------------------------------------------------
  doc.font(BASE_FONT).fontSize(20).fillColor(ACCENT).text("Request for Quotation", marginLeft, marginLeft, {
    width: contentWidth,
    align: "right",
  });
  doc
    .fontSize(10)
    .fillColor(MUTED)
    .text(`RFQ # ${data.rfqNumber}`, { width: contentWidth, align: "right" })
    .text(`Date: ${formatDate(data.createdAt)}`, { width: contentWidth, align: "right" })
    .text(`Status: ${data.status}`, { width: contentWidth, align: "right" });
  doc.fillColor(TEXT);

  let y = doc.y + 14;

  // ---- Requested By (Construction Site / Site not specified) ----------
  // Identity privacy: builder personal name, email, and phone are NEVER
  // exposed on this document. The requesting party is represented ONLY by
  // the construction site name (or "Site not specified" fallback).
  const colWidth = contentWidth / 2 - 10;
  const colRightX = marginLeft + colWidth + 20;

  doc.fontSize(11).fillColor(ACCENT).text("Requested By", marginLeft, y, { width: colWidth });
  doc.text("Supplier", colRightX, y, { width: colWidth });
  y = doc.y + 4;

  doc.fontSize(10).fillColor(TEXT);
  const requestedBy = data.site?.name?.trim() || "Site not specified";
  doc.text(requestedBy, marginLeft, y, { width: colWidth });
  const leftBottom = doc.y;

  doc.fontSize(10).fillColor(TEXT);
  doc.text(BUILDOHUB_COMPANY.name, colRightX, y, { width: colWidth });
  const rightBottom = doc.y;

  y = Math.max(leftBottom, rightBottom) + 16;

  // ---- Site / Delivery --------------------------------------------------
  if (y + 60 > pageBottom) {
    doc.addPage();
    y = marginLeft;
  }

  doc.fontSize(11).fillColor(ACCENT).text("Delivery", marginLeft, y, { width: contentWidth });
  y = doc.y + 4;
  doc.fontSize(10).fillColor(TEXT);

  // Only the site pincode is shown to the supplier — site name, street,
  // city, and state are all masked.
  const deliveryLines: string[] = [];
  const pincode =
    data.site?.pincode ??
    (data.deliveryAddress ? data.deliveryAddress.match(/\b\d{6}\b/)?.[0] ?? null : null);
  if (pincode) {
    deliveryLines.push(`Site Pincode: ${pincode}`);
  } else {
    deliveryLines.push("Site Pincode: Not specified");
  }
  deliveryLines.push(`Requested delivery date: ${formatDate(data.deliveryDate)}`);

  doc.text(deliveryLines.join("\n"), marginLeft, y, { width: contentWidth });
  y = doc.y + 16;

  // ---- Line items table -------------------------------------------------
  const colSr = marginLeft;
  const colSrW = 30;
  const colDesc = colSr + colSrW;
  const colDescW = contentWidth * 0.55;
  const colQty = colDesc + colDescW;
  const colQtyW = contentWidth * 0.2;
  const colUnit = colQty + colQtyW;
  const colUnitW = contentWidth - colSrW - colDescW - colQtyW;

  const drawTableHeader = () => {
    doc.fontSize(10).fillColor(ACCENT);
    doc.text("#", colSr, y, { width: colSrW });
    doc.text("Product / Specification", colDesc, y, { width: colDescW });
    doc.text("Quantity", colQty, y, { width: colQtyW, align: "right" });
    doc.text("Unit", colUnit, y, { width: colUnitW, align: "right" });
    doc.fillColor(TEXT);
    y += 16;
    doc
      .moveTo(marginLeft, y)
      .lineTo(marginLeft + contentWidth, y)
      .strokeColor("#D0D0D0")
      .stroke();
    y += 6;
  };

  if (y + 40 > pageBottom) {
    doc.addPage();
    y = marginLeft;
  }
  doc.fontSize(12).fillColor(ACCENT).text("Requested Items", marginLeft, y, { width: contentWidth });
  y = doc.y + 6;
  drawTableHeader();

  doc.fontSize(9).fillColor(TEXT);
  for (let i = 0; i < data.lineItems.length; i++) {
    const li = data.lineItems[i];
    const descriptionText = li.description ? `${li.productName} \u2014 ${li.description}` : li.productName;
    const { qtyText, unitText } = formatRfqItemQtyAndUnit(li.quantity, li.unit);
    const descHeight = doc.heightOfString(descriptionText, { width: colDescW });
    const qtyHeight = doc.heightOfString(qtyText, { width: colQtyW });
    const unitHeight = doc.heightOfString(unitText, { width: colUnitW });
    const rowHeight = Math.max(18, descHeight + 8, qtyHeight + 8, unitHeight + 8);

    if (y + rowHeight > pageBottom) {
      doc.addPage();
      y = marginLeft;
      drawTableHeader();
      doc.fontSize(9).fillColor(TEXT);
    }

    doc.text(String(i + 1), colSr, y, { width: colSrW });
    doc.text(descriptionText, colDesc, y, { width: colDescW });
    doc.text(qtyText, colQty, y, { width: colQtyW, align: "right" });
    doc.text(unitText, colUnit, y, { width: colUnitW, align: "right" });

    y += rowHeight;
  }

  y += 6;
  doc
    .moveTo(marginLeft, y)
    .lineTo(marginLeft + contentWidth, y)
    .strokeColor("#D0D0D0")
    .stroke();
  y += 14;

  // ---- Notes footer -------------------------------------------------
  if (data.notes) {
    if (y + 40 > pageBottom) {
      doc.addPage();
      y = marginLeft;
    }
    doc.fontSize(11).fillColor(ACCENT).text("Notes", marginLeft, y, { width: contentWidth });
    doc.fontSize(9).fillColor(TEXT).text(data.notes, marginLeft, doc.y + 4, { width: contentWidth });
  }

  // ---- Page numbering ---------------------------------------------------
  // Drawn as a final pass across every page already created above (rather
  // than per-page as content is drawn), using pdfkit's bufferPages mode —
  // mirrors the standard pdfkit page-numbering recipe and avoids any
  // interaction with the mid-page addPage() calls used for pagination
  // above. The caller (renderRfqPdf below) creates the document with
  // `bufferPages: true` for exactly this reason.
  const pageRange = doc.bufferedPageRange();
  for (let i = pageRange.start; i < pageRange.start + pageRange.count; i++) {
    doc.switchToPage(i);
    const pageBottom = doc.page.height - doc.page.margins.bottom;
    const savedBottomMargin = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc
      .fontSize(8)
      .fillColor(MUTED)
      .text(`Page ${i + 1} of ${pageRange.count}`, marginLeft, pageBottom + 10, {
        width: contentWidth,
        align: "center",
        lineBreak: false,
      });
    doc.text(`Generated via ${BUILDOHUB_COMPANY.name}`, marginLeft, pageBottom + 22, {
      width: contentWidth,
      align: "center",
      lineBreak: false,
    });
    doc.page.margins.bottom = savedBottomMargin;
  }
  doc.fillColor(TEXT);
}

/**
 * Creates a fresh A4 PDFDocument, registers the rupee-capable font, draws
 * the RFQ content via renderRfqPdfContent, and resolves with the complete
 * PDF buffer. `bufferPages: true` lets renderRfqPdfContent go back and
 * stamp "Page X of N" on every page after all content (and therefore the
 * true final page count) is known.
 */
export function renderRfqPdf(data: RfqPdfData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 40, bufferPages: true });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk) => chunks.push(chunk as Buffer));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    useRupeeCapableFont(doc);

    renderRfqPdfContent(doc, data);

    doc.end();
  });
}
