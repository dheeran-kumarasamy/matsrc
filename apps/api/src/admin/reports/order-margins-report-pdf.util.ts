import PDFDocument from "pdfkit";
import { useRupeeCapableFont, PDF_BASE_FONT } from "src/common/pdf-fonts";
import { BUILDOHUB_COMPANY } from "src/common/company-info";
import {
  ORDER_MARGIN_REPORT_FIELDS,
  type OrderMarginFieldKey,
  type OrderMarginReportResult,
  type OrderMarginRow,
} from "@matsrc/db";

export type OrderMarginsPdfMetadata = {
  dateFrom?: string | null;
  dateTo?: string | null;
  statusFilter?: string | null;
  maskSupplier: boolean;
  maskBuyer: boolean;
};

type PdfColumn = {
  key: OrderMarginFieldKey;
  label: string;
  w: number;
  align: "left" | "right";
  highlight?: boolean;
  getText: (row: OrderMarginRow) => string;
  getTotal?: (report: OrderMarginReportResult) => string;
};

const TEXT = "#0f172a";
const MUTED = "#64748b";
const BORDER = "#e2e8f0";
const HEADER_BG = "#1e293b";
const ALT_BG = "#f8fafc";
const MARGIN_BG = "#ecfdf5";
const TOTAL_BG = "#f1f5f9";

function formatDateDisplay(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

function formatMoneyInr(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `₹${value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatPct(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `${value.toFixed(2)}%`;
}

function buildColumns(report: OrderMarginReportResult, contentWidth: number): PdfColumn[] {
  const rawCols: Array<Omit<PdfColumn, "w"> & { weight: number }> = [];

  for (const field of report.selectedFields) {
    const label = ORDER_MARGIN_REPORT_FIELDS.find((f) => f.key === field)?.label ?? field;
    switch (field) {
      case "orderRef":
        rawCols.push({ key: field, label, weight: 74, align: "left", getText: (r) => r.orderRef });
        break;
      case "orderDate":
        rawCols.push({ key: field, label: "Date", weight: 54, align: "left", getText: (r) => formatDateDisplay(r.orderDate) });
        break;
      case "orderStatus":
        rawCols.push({ key: field, label, weight: 56, align: "left", getText: (r) => r.orderStatus });
        break;
      case "marginSource":
        rawCols.push({
          key: field,
          label,
          weight: 54,
          align: "left",
          getText: (r) => (r.marginSource === "ACTUAL" ? (r.usesLegacySupplierFallback ? "Actual*" : "Actual") : "Est."),
        });
        break;
      case "invoiceNumber":
        rawCols.push({ key: field, label: "Inv #", weight: 66, align: "left", getText: (r) => r.invoiceNumber ?? "—" });
        break;
      case "supplierInvoiceNumber":
        rawCols.push({ key: field, label: "Sup Inv #", weight: 66, align: "left", getText: (r) => r.supplierInvoiceNumber ?? "—" });
        break;
      case "buyerName":
        rawCols.push({ key: field, label, weight: 72, align: "left", getText: (r) => r.buyerName });
        break;
      case "supplierName":
        rawCols.push({ key: field, label, weight: 72, align: "left", getText: (r) => r.supplierName });
        break;
      case "buyerExclGst":
        rawCols.push({
          key: field,
          label,
          weight: 66,
          align: "right",
          getText: (r) => formatMoneyInr(r.buyerExclGst),
          getTotal: (rep) => formatMoneyInr(rep.totals.totalBuyerExclGst),
        });
        break;
      case "supplierExclGst":
        rawCols.push({
          key: field,
          label,
          weight: 66,
          align: "right",
          getText: (r) => formatMoneyInr(r.supplierExclGst),
          getTotal: (rep) => formatMoneyInr(rep.totals.totalSupplierExclGst),
        });
        break;
      case "marginExclGst":
        rawCols.push({
          key: field,
          label,
          weight: 64,
          align: "right",
          highlight: true,
          getText: (r) => formatMoneyInr(r.marginExclGst),
          getTotal: (rep) => formatMoneyInr(rep.totals.totalMarginExclGst),
        });
        break;
      case "marginPctExclGst":
        rawCols.push({
          key: field,
          label: "M% Excl.",
          weight: 46,
          align: "right",
          highlight: true,
          getText: (r) => formatPct(r.marginPctExclGst),
          getTotal: (rep) => formatPct(rep.totals.blendedMarginPctExclGst),
        });
        break;
      case "buyerGst":
        rawCols.push({
          key: field,
          label,
          weight: 60,
          align: "right",
          getText: (r) => formatMoneyInr(r.buyerGst),
          getTotal: (rep) => formatMoneyInr(rep.totals.totalBuyerGst),
        });
        break;
      case "supplierGst":
        rawCols.push({
          key: field,
          label,
          weight: 60,
          align: "right",
          getText: (r) => formatMoneyInr(r.supplierGst),
          getTotal: (rep) => formatMoneyInr(rep.totals.totalSupplierGst),
        });
        break;
      case "gstDelta":
        rawCols.push({
          key: field,
          label,
          weight: 56,
          align: "right",
          getText: (r) => formatMoneyInr(r.gstDelta),
          getTotal: (rep) => formatMoneyInr(rep.totals.totalGstDelta),
        });
        break;
      case "buyerInclGst":
        rawCols.push({
          key: field,
          label,
          weight: 68,
          align: "right",
          getText: (r) => formatMoneyInr(r.buyerInclGst),
          getTotal: (rep) => formatMoneyInr(rep.totals.totalBuyerInclGst),
        });
        break;
      case "supplierInclGst":
        rawCols.push({
          key: field,
          label,
          weight: 68,
          align: "right",
          getText: (r) => formatMoneyInr(r.supplierInclGst),
          getTotal: (rep) => formatMoneyInr(rep.totals.totalSupplierInclGst),
        });
        break;
      case "marginInclGst":
        rawCols.push({
          key: field,
          label,
          weight: 64,
          align: "right",
          highlight: true,
          getText: (r) => formatMoneyInr(r.marginInclGst),
          getTotal: (rep) => formatMoneyInr(rep.totals.totalMarginInclGst),
        });
        break;
      case "marginPctInclGst":
        rawCols.push({
          key: field,
          label: "M% Incl.",
          weight: 46,
          align: "right",
          highlight: true,
          getText: (r) => formatPct(r.marginPctInclGst),
          getTotal: (rep) => formatPct(rep.totals.blendedMarginPctInclGst),
        });
        break;
    }
  }

  const totalWeight = rawCols.reduce((sum, col) => sum + col.weight, 0) || 1;
  return rawCols.map(({ weight, ...rest }) => ({
    ...rest,
    w: (weight / totalWeight) * contentWidth,
  }));
}

export function renderOrderMarginsReportPdf(
  report: OrderMarginReportResult,
  meta: OrderMarginsPdfMetadata
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      layout: "landscape",
      margin: 24,
      bufferPages: true,
    });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk) => chunks.push(chunk as Buffer));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    useRupeeCapableFont(doc);

    const marginLeft = 24;
    const contentWidth = doc.page.width - marginLeft * 2;
    const pageBottom = doc.page.height - 36;

    doc
      .font(PDF_BASE_FONT)
      .fontSize(14)
      .fillColor(TEXT)
      .text(`${BUILDOHUB_COMPANY.name} — Order Margin Report (Excl. & Incl. GST)`, marginLeft, 22, {
        width: contentWidth,
      });

    const dateLabel =
      meta.dateFrom && meta.dateTo
        ? `${meta.dateFrom} to ${meta.dateTo}`
        : meta.dateFrom
          ? `From ${meta.dateFrom}`
          : meta.dateTo
            ? `Up to ${meta.dateTo}`
            : "All Dates";

    const subtitleParts = [
      `Date Range: ${dateLabel}`,
      `Status: ${meta.statusFilter && meta.statusFilter !== "ALL" ? meta.statusFilter : "All Orders"}`,
      `Mask Supplier: ${meta.maskSupplier ? "Yes" : "No"}`,
      `Mask Buyer: ${meta.maskBuyer ? "Yes" : "No"}`,
      `Generated: ${formatDateDisplay(new Date().toISOString())}`,
    ];
    doc.fontSize(7.5).fillColor(MUTED).text(subtitleParts.join("   |   "), marginLeft, 40, {
      width: contentWidth,
    });

    const t = report.totals;
    const summaryLine =
      `Orders: ${t.selectedOrdersCount} (${t.actualOrdersCount} Actual, ${t.estimatedOrdersCount} Est.)   ·   ` +
      `Margin Excl. GST: ${formatMoneyInr(t.totalMarginExclGst)} (${formatPct(t.blendedMarginPctExclGst)})   ·   ` +
      `Margin Incl. GST: ${formatMoneyInr(t.totalMarginInclGst)} (${formatPct(t.blendedMarginPctInclGst)})   ·   ` +
      `GST Delta: ${formatMoneyInr(t.totalGstDelta)}`;
    doc.fontSize(7.8).fillColor(TEXT).text(summaryLine, marginLeft, 53, { width: contentWidth });

    const cols = buildColumns(report, contentWidth);
    const fontSize = cols.length > 14 ? 5.8 : cols.length > 10 ? 6.4 : 7.0;

    const drawHeader = (startY: number): number => {
      doc.font(PDF_BASE_FONT).fontSize(fontSize);
      const headerHeight = Math.max(
        20,
        Math.max(...cols.map((col) => doc.heightOfString(col.label, { width: Math.max(16, col.w - 4) }))) + 8
      );
      doc.rect(marginLeft, startY, contentWidth, headerHeight).fill(HEADER_BG);
      doc.fillColor("#ffffff");

      let curX = marginLeft;
      for (const col of cols) {
        doc.text(col.label, curX + 2, startY + 4, {
          width: Math.max(16, col.w - 4),
          align: col.align,
        });
        curX += col.w;
      }
      return startY + headerHeight + 1;
    };

    let y = drawHeader(69);

    if (report.rows.length === 0) {
      doc
        .fontSize(9.5)
        .fillColor(MUTED)
        .text("No orders found for the selected filters.", marginLeft, y + 12, {
          width: contentWidth,
          align: "center",
        });
    } else {
      for (let i = 0; i < report.rows.length; i += 1) {
        const row = report.rows[i];
        doc.font(PDF_BASE_FONT).fontSize(fontSize);
        const cellTexts = cols.map((col) => col.getText(row));
        const heights = cols.map((col, idx) =>
          doc.heightOfString(cellTexts[idx], { width: Math.max(16, col.w - 4) })
        );
        const rowHeight = Math.max(16, Math.max(...heights) + 6);

        if (y + rowHeight > pageBottom) {
          doc.addPage();
          y = drawHeader(24);
        }

        if (i % 2 === 1) {
          doc.rect(marginLeft, y, contentWidth, rowHeight).fill(ALT_BG);
        }

        let curX = marginLeft;
        for (let c = 0; c < cols.length; c += 1) {
          const col = cols[c];
          if (col.highlight) {
            doc.rect(curX, y, col.w, rowHeight).fill(MARGIN_BG);
          }
          doc.font(PDF_BASE_FONT).fontSize(fontSize).fillColor(TEXT);
          doc.text(cellTexts[c], curX + 2, y + 3, {
            width: Math.max(16, col.w - 4),
            align: col.align,
          });
          curX += col.w;
        }

        doc
          .moveTo(marginLeft, y + rowHeight)
          .lineTo(marginLeft + contentWidth, y + rowHeight)
          .strokeColor(BORDER)
          .lineWidth(0.5)
          .stroke();

        y += rowHeight;
      }

      // Totals row
      const totalsHeight = 20;
      if (y + totalsHeight > pageBottom) {
        doc.addPage();
        y = drawHeader(24);
      }
      doc.rect(marginLeft, y, contentWidth, totalsHeight).fill(TOTAL_BG);
      let curX = marginLeft;
      for (let c = 0; c < cols.length; c += 1) {
        const col = cols[c];
        const text = c === 0 ? `TOTAL (${t.selectedOrdersCount})` : col.getTotal ? col.getTotal(report) : "";
        doc.font(PDF_BASE_FONT).fontSize(fontSize).fillColor(TEXT);
        doc.text(text, curX + 2, y + 6, {
          width: Math.max(16, col.w - 4),
          align: col.align,
          lineBreak: false,
        });
        curX += col.w;
      }
      y += totalsHeight + 6;
      if (report.rows.some((r) => r.usesLegacySupplierFallback)) {
        doc
          .fontSize(6.5)
          .fillColor(MUTED)
          .text(
            "* Actual* indicates legacy confirmed supplier invoice using confirmed* fields where supplierConfirmed* payable fields were not yet recorded.",
            marginLeft,
            y,
            { width: contentWidth }
          );
      }
    }

    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i += 1) {
      doc.switchToPage(i);
      const savedBottomMargin = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc
        .font(PDF_BASE_FONT)
        .fontSize(7.5)
        .fillColor(MUTED)
        .text(`Page ${i + 1} of ${range.count}`, marginLeft, doc.page.height - 20, {
          width: contentWidth,
          align: "right",
          lineBreak: false,
        });
      doc.page.margins.bottom = savedBottomMargin;
    }

    doc.end();
  });
}

