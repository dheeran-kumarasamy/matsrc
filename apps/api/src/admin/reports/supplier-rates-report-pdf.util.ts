import PDFDocument from "pdfkit";
import { useRupeeCapableFont, PDF_BASE_FONT } from "src/common/pdf-fonts";
import { BUILDOHUB_COMPANY } from "src/common/company-info";
import {
  getCellComparisonRate,
  SUPPLIER_RATES_REPORT_FIELDS,
  type SupplierRateComparisonRow,
  type SupplierRatesReportResult,
} from "@matsrc/db";

export type SupplierRatesPdfMetadata = {
  dateFrom?: string | null;
  dateTo?: string | null;
  statusFilter?: string | null;
  maskSupplier: boolean;
  maskBuyer: boolean;
  includeCandidateRates: boolean;
};

type PdfColumn = {
  id: string;
  label: string;
  w: number;
  align: "left" | "right";
  supplierId?: string;
  getText: (row: SupplierRateComparisonRow) => string;
  isHighlighted?: (row: SupplierRateComparisonRow) => boolean;
};

const TEXT = "#0f172a";
const MUTED = "#64748b";
const BORDER = "#e2e8f0";
const HEADER_BG = "#1e293b";
const LOWEST_CELL_BG = "#ecfdf5";
const ALT_BG = "#f8fafc";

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

function buildColumns(report: SupplierRatesReportResult, contentWidth: number): PdfColumn[] {
  const rawCols: Array<Omit<PdfColumn, "w"> & { weight: number }> = [];

  for (const field of report.selectedFields) {
    if (field === "supplierColumns") {
      for (const sup of report.suppliers) {
        rawCols.push({
          id: `sup:${sup.supplierId}`,
          label: sup.supplierName,
          weight: 74,
          align: "right",
          supplierId: sup.supplierId,
          getText: (row) => {
            const cell = row.ratesBySupplier[sup.supplierId];
            if (!cell) return "—";
            const tags: string[] = [];
            if (cell.isLowest) tags.push("Lowest");
            if (cell.isSelected) tags.push("Selected");
            const rate = getCellComparisonRate(cell, report.reportMode ?? "supplier");
            return tags.length > 0
              ? `${formatMoneyInr(rate)}\n(${tags.join(" · ")})`
              : formatMoneyInr(rate);
          },
          isHighlighted: (row) => Boolean(row.ratesBySupplier[sup.supplierId]?.isLowest),
        });
      }
      continue;
    }

    const fieldLabel = SUPPLIER_RATES_REPORT_FIELDS.find((f) => f.key === field)?.label ?? field;
    switch (field) {
      case "orderRef":
        rawCols.push({ id: field, label: fieldLabel, weight: 74, align: "left", getText: (r) => r.orderRef });
        break;
      case "orderDate":
        rawCols.push({
          id: field,
          label: fieldLabel,
          weight: 56,
          align: "left",
          getText: (r) => formatDateDisplay(r.orderDate),
        });
        break;
      case "orderStatus":
        rawCols.push({ id: field, label: fieldLabel, weight: 58, align: "left", getText: (r) => r.orderStatus });
        break;
      case "buyerName":
        rawCols.push({ id: field, label: fieldLabel, weight: 74, align: "left", getText: (r) => r.buyerName });
        break;
      case "productName":
        rawCols.push({ id: field, label: fieldLabel, weight: 140, align: "left", getText: (r) => r.productName });
        break;
      case "quantity":
        rawCols.push({
          id: field,
          label: "Qty",
          weight: 52,
          align: "right",
          getText: (r) => `${r.quantity} ${r.unit}`,
        });
        break;
      case "lowestRate":
        rawCols.push({
          id: field,
          label: fieldLabel,
          weight: 62,
          align: "right",
          getText: (r) => formatMoneyInr(r.lowestRate),
        });
        break;
      case "highestRate":
        rawCols.push({
          id: field,
          label: fieldLabel,
          weight: 62,
          align: "right",
          getText: (r) => formatMoneyInr(r.highestRate),
        });
        break;
      case "rateSpread":
        rawCols.push({
          id: field,
          label: "Spread",
          weight: 56,
          align: "right",
          getText: (r) => formatMoneyInr(r.rateSpread),
        });
        break;
      case "quotedCount":
        rawCols.push({
          id: field,
          label: "Quotes",
          weight: 42,
          align: "right",
          getText: (r) => String(r.quotedCount),
        });
        break;
      case "winningSupplier":
        rawCols.push({
          id: field,
          label: fieldLabel,
          weight: 76,
          align: "left",
          getText: (r) => r.winningSupplier ?? "—",
        });
        break;
      case "winningRate":
        rawCols.push({
          id: field,
          label: fieldLabel,
          weight: 62,
          align: "right",
          getText: (r) => formatMoneyInr(r.winningRate),
        });
        break;
      case "buyerRate":
        rawCols.push({
          id: field,
          label: fieldLabel,
          weight: 62,
          align: "right",
          getText: (r) => formatMoneyInr(r.buyerRate),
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

export function renderSupplierRatesReportPdf(
  report: SupplierRatesReportResult,
  meta: SupplierRatesPdfMetadata
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      layout: "landscape",
      margin: 28,
      bufferPages: true,
    });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk) => chunks.push(chunk as Buffer));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    useRupeeCapableFont(doc);

    const marginLeft = 28;
    const contentWidth = doc.page.width - marginLeft * 2;
    const pageBottom = doc.page.height - 38;

    const isBuyerDelivered = (report.reportMode ?? "supplier") === "buyer-delivered";
    doc.font(PDF_BASE_FONT).fontSize(14).fillColor(TEXT).text(
      isBuyerDelivered
        ? `${BUILDOHUB_COMPANY.name} — Final Rates Delivered to Buyer Report`
        : `${BUILDOHUB_COMPANY.name} — Comparable Supplier Rates Report`,
      marginLeft,
      26,
      { width: contentWidth }
    );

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
    doc.fontSize(8).fillColor(MUTED).text(subtitleParts.join("   |   "), marginLeft, 45, {
      width: contentWidth,
    });

    const summaryLine = `Selected Orders: ${report.summary.selectedOrdersCount} of ${report.summary.totalOrdersCount}   ·   Comparable Product Rows: ${report.summary.totalLineItemsCount}   ·   Rate Entries: ${report.summary.totalRateRowsCount}   ·   Suppliers Compared: ${report.summary.distinctSuppliersCount}`;
    doc.fontSize(8).fillColor(TEXT).text(summaryLine, marginLeft, 59, { width: contentWidth });

    const cols = buildColumns(report, contentWidth);
    const fontSize = cols.length > 12 ? 6.5 : 7.2;

    const drawHeader = (startY: number): number => {
      doc.font(PDF_BASE_FONT).fontSize(fontSize);
      const headerHeight = Math.max(
        20,
        Math.max(...cols.map((col) => doc.heightOfString(col.label, { width: Math.max(20, col.w - 6) }))) + 8
      );
      doc.rect(marginLeft, startY, contentWidth, headerHeight).fill(HEADER_BG);
      doc.fillColor("#ffffff");

      let curX = marginLeft;
      for (const col of cols) {
        doc.text(col.label, curX + 3, startY + 4, {
          width: Math.max(20, col.w - 6),
          align: col.align,
        });
        curX += col.w;
      }
      return startY + headerHeight + 2;
    };

    let y = drawHeader(76);

    if (report.rows.length === 0) {
      doc.fontSize(9.5).fillColor(MUTED).text(
        isBuyerDelivered
          ? "No buyer-delivered rate rows found for the selected orders and filters."
          : "No supplier rate rows found for the selected orders and filters.",
        marginLeft,
        y + 12,
        { width: contentWidth, align: "center" }
      );
    } else {
      for (let i = 0; i < report.rows.length; i += 1) {
        const row = report.rows[i];
        doc.font(PDF_BASE_FONT).fontSize(fontSize);

        const cellTexts = cols.map((col) => col.getText(row));
        const heights = cols.map((col, idx) =>
          doc.heightOfString(cellTexts[idx], { width: Math.max(20, col.w - 6) })
        );
        const rowHeight = Math.max(18, Math.max(...heights) + 8);

        if (y + rowHeight > pageBottom) {
          doc.addPage();
          y = drawHeader(28);
        }

        if (i % 2 === 1) {
          doc.rect(marginLeft, y, contentWidth, rowHeight).fill(ALT_BG);
        }

        let curX = marginLeft;
        for (let c = 0; c < cols.length; c += 1) {
          const col = cols[c];
          if (col.isHighlighted?.(row)) {
            doc.rect(curX, y, col.w, rowHeight).fill(LOWEST_CELL_BG);
          }
          doc.font(PDF_BASE_FONT).fontSize(fontSize).fillColor(TEXT);
          doc.text(cellTexts[c], curX + 3, y + 4, {
            width: Math.max(20, col.w - 6),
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
    }

    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i += 1) {
      doc.switchToPage(i);
      const savedBottomMargin = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc.font(PDF_BASE_FONT).fontSize(7.5).fillColor(MUTED).text(
        `Page ${i + 1} of ${range.count}`,
        marginLeft,
        doc.page.height - 22,
        { width: contentWidth, align: "right", lineBreak: false }
      );
      doc.page.margins.bottom = savedBottomMargin;
    }

    doc.end();
  });
}
