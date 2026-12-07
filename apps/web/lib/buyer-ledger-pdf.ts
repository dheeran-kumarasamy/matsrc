import PDFDocument from "pdfkit";
import { BUILDOHUB_COMPANY } from "@/lib/company-info";
import { PDF_BASE_FONT, PDF_BASE_FONT_BOLD, useRupeeCapableFont } from "@/lib/pdf-fonts";
import type { BuyerLedgerResponse } from "@/lib/buyer-ledger";

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function fmtInr(amount: number): string {
  const sign = amount < 0 ? "-" : "";
  const abs = Math.abs(amount);
  return `${sign}₹${abs.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * Renders the Buyer Purchase & Payment Ledger Statement as an A4 PDF using
 * the shared embedded DejaVu Sans font so all ₹ amounts render reliably.
 */
export function renderBuyerLedgerPdf(
  ledger: BuyerLedgerResponse,
  buyer: { name: string; companyName?: string | null; email?: string | null },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margin: 36,
      bufferPages: true,
      autoFirstPage: true,
    });

    const chunks: Buffer[] = [];
    doc.on("data", (chunk) => chunks.push(chunk as Buffer));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    useRupeeCapableFont(doc);

    const startX = 36;
    const pageWidth = 523;
    const pageBottomLimit = 770;

    function drawHeader() {
      doc.font(PDF_BASE_FONT_BOLD).fontSize(13).fillColor("#0f172a").text(BUILDOHUB_COMPANY.name, startX, 34);
      doc
        .font(PDF_BASE_FONT)
        .fontSize(8)
        .fillColor("#64748b")
        .text(BUILDOHUB_COMPANY.legalName, startX, 50)
        .text(
          [BUILDOHUB_COMPANY.addressLine, BUILDOHUB_COMPANY.city, BUILDOHUB_COMPANY.state, BUILDOHUB_COMPANY.pincode]
            .filter(Boolean)
            .join(", "),
          startX,
          61,
          { width: 250 },
        );

      doc
        .font(PDF_BASE_FONT_BOLD)
        .fontSize(13)
        .fillColor("#0f172a")
        .text("BUYER ACCOUNT LEDGER", startX + 240, 34, { width: 283, align: "right" });
      doc
        .font(PDF_BASE_FONT)
        .fontSize(8.5)
        .fillColor("#475569")
        .text(`Account: ${buyer.companyName?.trim() || buyer.name}`, startX + 240, 50, { width: 283, align: "right" })
        .text(`Generated: ${fmtDate(new Date().toISOString())}`, startX + 240, 62, { width: 283, align: "right" });

      const siteFilter =
        ledger.appliedFilters.siteId === "all"
          ? "All Sites"
          : (ledger.sites.find((s) => s.id === ledger.appliedFilters.siteId)?.name ?? "Filtered Site");
      const periodText =
        ledger.appliedFilters.dateFrom || ledger.appliedFilters.dateTo
          ? `${ledger.appliedFilters.dateFrom ?? "Start"} to ${ledger.appliedFilters.dateTo ?? "Today"}`
          : "All Dates";
      doc
        .fontSize(7.5)
        .fillColor("#64748b")
        .text(`Scope: ${siteFilter} | Period: ${periodText}`, startX + 240, 74, { width: 283, align: "right" });

      doc.moveTo(startX, 92).lineTo(startX + pageWidth, 92).strokeColor("#cbd5e1").stroke();
    }

    drawHeader();

    let y = 104;

    // Summary KPI strip
    const boxWidth = (pageWidth - 24) / 4;
    const summaryBoxes = [
      { label: "Total Purchases", value: fmtInr(ledger.summary.totalPurchases) },
      { label: "Paid to Buildohub", value: fmtInr(ledger.summary.totalPaidToBuildohub) },
      { label: "Available Advance", value: fmtInr(ledger.summary.availableAdvanceBalance) },
      { label: "Balance Due", value: fmtInr(ledger.summary.totalBalanceDue) },
    ];

    summaryBoxes.forEach((box, idx) => {
      const bx = startX + idx * (boxWidth + 8);
      doc.roundedRect(bx, y, boxWidth, 42, 4).fillAndStroke("#f8fafc", "#cbd5e1");
      doc.font(PDF_BASE_FONT).fontSize(7.5).fillColor("#64748b").text(box.label, bx + 8, y + 7, { width: boxWidth - 16 });
      doc
        .font(PDF_BASE_FONT_BOLD)
        .fontSize(10)
        .fillColor("#0f172a")
        .text(box.value, bx + 8, y + 20, { width: boxWidth - 16 });
    });

    y += 58;

    function ensureSpace(neededHeight: number) {
      if (y + neededHeight > pageBottomLimit) {
        doc.addPage();
        drawHeader();
        y = 104;
      }
    }

    // Section 1: Order-Wise Summary Table
    doc.font(PDF_BASE_FONT_BOLD).fontSize(10).fillColor("#0f172a").text("1. Order-Wise Purchases & Payments", startX, y);
    y += 16;

    const orderCols = [
      { label: "Date", x: startX, w: 58, align: "left" as const },
      { label: "Order / Inv", x: startX + 60, w: 100, align: "left" as const },
      { label: "Site", x: startX + 162, w: 96, align: "left" as const },
      { label: "Status", x: startX + 260, w: 58, align: "left" as const },
      { label: "Purchase", x: startX + 320, w: 66, align: "right" as const },
      { label: "Settled", x: startX + 388, w: 66, align: "right" as const },
      { label: "Balance", x: startX + 456, w: 67, align: "right" as const },
    ];

    function drawOrderHeader() {
      doc.rect(startX, y, pageWidth, 18).fill("#e2e8f0");
      doc.font(PDF_BASE_FONT_BOLD).fontSize(7.5).fillColor("#0f172a");
      for (const col of orderCols) {
        doc.text(col.label, col.x + 2, y + 5, { width: col.w - 4, align: col.align });
      }
      y += 20;
    }

    drawOrderHeader();

    if (ledger.orders.length === 0) {
      doc.font(PDF_BASE_FONT).fontSize(8.5).fillColor("#64748b").text("No orders found for the selected filters.", startX, y);
      y += 20;
    } else {
      for (const row of ledger.orders) {
        if (y + 24 > pageBottomLimit) {
          doc.addPage();
          drawHeader();
          y = 104;
          drawOrderHeader();
        }
        const refText = row.invoiceNumber ? `${row.orderReference}\n${row.invoiceNumber}` : row.orderReference;
        const rowH = row.invoiceNumber ? 24 : 16;
        doc.font(PDF_BASE_FONT).fontSize(7.5).fillColor("#1e293b");
        doc.text(fmtDate(row.createdAt), orderCols[0].x + 2, y + 2, { width: orderCols[0].w - 4 });
        doc.text(refText, orderCols[1].x + 2, y + 2, { width: orderCols[1].w - 4 });
        doc.text(row.siteName, orderCols[2].x + 2, y + 2, { width: orderCols[2].w - 4 });
        doc.text(row.paymentState, orderCols[3].x + 2, y + 2, { width: orderCols[3].w - 4 });
        doc.text(fmtInr(row.purchaseAmount), orderCols[4].x + 2, y + 2, { width: orderCols[4].w - 4, align: "right" });
        doc.text(fmtInr(row.settledAmount), orderCols[5].x + 2, y + 2, { width: orderCols[5].w - 4, align: "right" });
        doc
          .font(PDF_BASE_FONT_BOLD)
          .text(fmtInr(row.balanceDue), orderCols[6].x + 2, y + 2, { width: orderCols[6].w - 4, align: "right" });

        doc.moveTo(startX, y + rowH).lineTo(startX + pageWidth, y + rowH).strokeColor("#e2e8f0").stroke();
        y += rowH + 2;
      }
    }

    y += 14;
    ensureSpace(54);

    // Section 2: Chronological Transaction Statement
    doc.font(PDF_BASE_FONT_BOLD).fontSize(10).fillColor("#0f172a").text("2. Chronological Statement (Debit / Credit)", startX, y);
    y += 16;

    const stmtCols = [
      { label: "Date", x: startX, w: 58, align: "left" as const },
      { label: "Ref #", x: startX + 60, w: 86, align: "left" as const },
      { label: "Particulars", x: startX + 148, w: 158, align: "left" as const },
      { label: "Debit", x: startX + 308, w: 70, align: "right" as const },
      { label: "Credit", x: startX + 380, w: 70, align: "right" as const },
      { label: "Balance", x: startX + 452, w: 71, align: "right" as const },
    ];

    function drawStmtHeader() {
      doc.rect(startX, y, pageWidth, 18).fill("#e2e8f0");
      doc.font(PDF_BASE_FONT_BOLD).fontSize(7.5).fillColor("#0f172a");
      for (const col of stmtCols) {
        doc.text(col.label, col.x + 2, y + 5, { width: col.w - 4, align: col.align });
      }
      y += 20;
    }

    drawStmtHeader();

    if (ledger.statement.length === 0) {
      doc.font(PDF_BASE_FONT).fontSize(8.5).fillColor("#64748b").text("No statement entries for the selected filters.", startX, y);
    } else {
      for (const entry of ledger.statement) {
        if (y + 24 > pageBottomLimit) {
          doc.addPage();
          drawHeader();
          y = 104;
          drawStmtHeader();
        }
        const descH = doc.heightOfString(entry.particulars, { width: stmtCols[2].w - 4 });
        const rowH = Math.max(16, Math.ceil(descH) + 6);

        doc.font(PDF_BASE_FONT).fontSize(7.5).fillColor("#1e293b");
        doc.text(fmtDate(entry.date), stmtCols[0].x + 2, y + 2, { width: stmtCols[0].w - 4 });
        doc.text(entry.reference, stmtCols[1].x + 2, y + 2, { width: stmtCols[1].w - 4 });
        doc.text(entry.particulars, stmtCols[2].x + 2, y + 2, { width: stmtCols[2].w - 4 });
        doc.text(entry.debitAmount > 0 ? fmtInr(entry.debitAmount) : "-", stmtCols[3].x + 2, y + 2, {
          width: stmtCols[3].w - 4,
          align: "right",
        });
        doc.text(entry.creditAmount > 0 ? fmtInr(entry.creditAmount) : "-", stmtCols[4].x + 2, y + 2, {
          width: stmtCols[4].w - 4,
          align: "right",
        });
        doc
          .font(PDF_BASE_FONT_BOLD)
          .text(fmtInr(entry.runningBalance), stmtCols[5].x + 2, y + 2, {
            width: stmtCols[5].w - 4,
            align: "right",
          });

        doc.moveTo(startX, y + rowH).lineTo(startX + pageWidth, y + rowH).strokeColor("#e2e8f0").stroke();
        y += rowH + 2;
      }
    }

    const pages = doc.bufferedPageRange();
    for (let i = 0; i < pages.count; i++) {
      doc.switchToPage(i);
      doc
        .font(PDF_BASE_FONT)
        .fontSize(7)
        .fillColor("#94a3b8")
        .text(
          `Buildohub Buyer Account Statement • Page ${i + 1} of ${pages.count}`,
          startX,
          800,
          { width: pageWidth, align: "center" },
        );
    }

    doc.end();
  });
}

