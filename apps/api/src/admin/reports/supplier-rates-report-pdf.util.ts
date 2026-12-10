import PDFDocument from "pdfkit";
import { useRupeeCapableFont, PDF_BASE_FONT } from "src/common/pdf-fonts";
import { BUILDOHUB_COMPANY } from "src/common/company-info";
import type { SupplierRatesReportResult } from "@matsrc/db";

export type SupplierRatesPdfMetadata = {
  dateFrom?: string | null;
  dateTo?: string | null;
  statusFilter?: string | null;
  maskSupplier: boolean;
  maskBuyer: boolean;
  includeCandidateRates: boolean;
};

const TEXT = "#0f172a";
const MUTED = "#64748b";
const BORDER = "#e2e8f0";
const HEADER_BG = "#1e293b";
const SELECTED_BG = "#ecfdf5";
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

export function renderSupplierRatesReportPdf(
  report: SupplierRatesReportResult,
  meta: SupplierRatesPdfMetadata
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      layout: "landscape",
      margin: 32,
      bufferPages: true,
    });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk) => chunks.push(chunk as Buffer));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    useRupeeCapableFont(doc);

    const marginLeft = 32;
    const contentWidth = doc.page.width - marginLeft * 2; // ~777.89 pt
    const pageBottom = doc.page.height - 40;

    // Header
    doc.font(PDF_BASE_FONT).fontSize(15).fillColor(TEXT).text(
      `${BUILDOHUB_COMPANY.name} — Product-Wise Supplier Rates Report`,
      marginLeft,
      28,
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
    doc.fontSize(8.5).fillColor(MUTED).text(subtitleParts.join("   |   "), marginLeft, 48, {
      width: contentWidth,
    });

    const summaryLine = `Selected Orders: ${report.summary.selectedOrdersCount} of ${report.summary.totalOrdersCount}   ·   Line Items: ${report.summary.totalLineItemsCount}   ·   Rate Entries: ${report.summary.totalRateRowsCount}   ·   Suppliers: ${report.summary.distinctSuppliersCount}   ·   Buyers: ${report.summary.distinctBuyersCount}`;
    doc.fontSize(8.5).fillColor(TEXT).text(summaryLine, marginLeft, 63, { width: contentWidth });

    let y = 82;

    const cols = [
      { key: "orderRef", label: "Order Ref", x: marginLeft, w: 80, align: "left" as const },
      { key: "orderDate", label: "Date", x: marginLeft + 80, w: 58, align: "left" as const },
      { key: "buyer", label: "Buyer", x: marginLeft + 138, w: 84, align: "left" as const },
      { key: "product", label: "Product", x: marginLeft + 222, w: 162, align: "left" as const },
      { key: "qty", label: "Qty", x: marginLeft + 384, w: 54, align: "right" as const },
      { key: "supplier", label: "Supplier", x: marginLeft + 438, w: 94, align: "left" as const },
      { key: "supRate", label: "Sup. Rate", x: marginLeft + 532, w: 68, align: "right" as const },
      { key: "buyerRate", label: "Buyer Rate", x: marginLeft + 600, w: 68, align: "right" as const },
      { key: "charges", label: "Charges", x: marginLeft + 668, w: 54, align: "right" as const },
      { key: "status", label: "Status", x: marginLeft + 722, w: 55, align: "left" as const },
    ];

    const drawHeader = (startY: number): number => {
      doc.rect(marginLeft, startY, contentWidth, 20).fill(HEADER_BG);
      doc.font(PDF_BASE_FONT).fontSize(7.5).fillColor("#ffffff");
      for (const col of cols) {
        doc.text(col.label, col.x + 3, startY + 6, {
          width: col.w - 6,
          align: col.align,
        });
      }
      return startY + 22;
    };

    y = drawHeader(y);

    if (report.rows.length === 0) {
      doc.fontSize(9.5).fillColor(MUTED).text(
        "No supplier rate rows found for the selected orders and filters.",
        marginLeft,
        y + 12,
        { width: contentWidth, align: "center" }
      );
    } else {
      for (let i = 0; i < report.rows.length; i += 1) {
        const row = report.rows[i];
        const qtyText = `${row.quantity} ${row.unit}`;
        const supRateText = formatMoneyInr(row.supplierUnitPrice);
        const buyerRateText = formatMoneyInr(row.buyerUnitPrice);
        const chargesText = row.extraCharges > 0 ? formatMoneyInr(row.extraCharges) : "—";
        const statusText = row.isSelected
          ? `${row.rateSourceLabel}\n(Selected)`
          : row.rateSource === "QUOTED"
            ? row.rateStatus.replace(/_/g, " ")
            : row.rateSourceLabel;

        doc.font(PDF_BASE_FONT).fontSize(7.5);
        const heights = [
          doc.heightOfString(row.orderRef, { width: cols[0].w - 6 }),
          doc.heightOfString(row.buyerName, { width: cols[2].w - 6 }),
          doc.heightOfString(row.productName, { width: cols[3].w - 6 }),
          doc.heightOfString(row.supplierName, { width: cols[5].w - 6 }),
          doc.heightOfString(statusText, { width: cols[9].w - 6 }),
        ];
        const rowHeight = Math.max(18, Math.max(...heights) + 8);

        if (y + rowHeight > pageBottom) {
          doc.addPage();
          y = drawHeader(32);
        }

        if (row.isSelected) {
          doc.rect(marginLeft, y, contentWidth, rowHeight).fill(SELECTED_BG);
        } else if (i % 2 === 1) {
          doc.rect(marginLeft, y, contentWidth, rowHeight).fill(ALT_BG);
        }

        doc.font(PDF_BASE_FONT).fontSize(7.5).fillColor(TEXT);
        doc.text(row.orderRef, cols[0].x + 3, y + 4, { width: cols[0].w - 6 });
        doc.text(formatDateDisplay(row.orderDate), cols[1].x + 3, y + 4, { width: cols[1].w - 6 });
        doc.text(row.buyerName, cols[2].x + 3, y + 4, { width: cols[2].w - 6 });
        doc.text(row.productName, cols[3].x + 3, y + 4, { width: cols[3].w - 6 });
        doc.text(qtyText, cols[4].x + 3, y + 4, { width: cols[4].w - 6, align: "right" });
        doc.text(row.supplierName, cols[5].x + 3, y + 4, { width: cols[5].w - 6 });
        doc.text(supRateText, cols[6].x + 3, y + 4, { width: cols[6].w - 6, align: "right" });
        doc.text(buyerRateText, cols[7].x + 3, y + 4, { width: cols[7].w - 6, align: "right" });
        doc.text(chargesText, cols[8].x + 3, y + 4, { width: cols[8].w - 6, align: "right" });
        doc.text(statusText, cols[9].x + 3, y + 4, { width: cols[9].w - 6 });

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
      doc.font(PDF_BASE_FONT).fontSize(7.5).fillColor(MUTED).text(
        `Page ${i + 1} of ${range.count}`,
        marginLeft,
        doc.page.height - 24,
        { width: contentWidth, align: "right" }
      );
    }

    doc.end();
  });
}

