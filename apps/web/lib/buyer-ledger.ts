import { resolveOrderFinalPayableAmount, roundCurrency } from "@matsrc/db";
import { formatCurrency } from "./currency";

export type BuyerLedgerFilters = {
  siteId?: string;
  dateFrom?: string;
  dateTo?: string;
  paymentStatus?: string; // "all" | "PAID" | "PARTIAL" | "UNPAID" | "PENDING_VERIFICATION"
  search?: string;
  includeUnconfirmed?: boolean;
};

export type BuyerLedgerSourceOrderItem = {
  id: string;
  productName: string;
  unit: string;
  quantity: number;
  unitPrice: number;
  taxAmount: number | null;
};

export type BuyerLedgerSourceOrder = {
  id: string;
  enquiryId: string | null;
  orderNumber: string | null;
  status: string;
  paymentStatus: string;
  paymentMethod: string;
  totalAmount: number;
  taxAmount: number | null;
  finalPayableAmount: number | null;
  createdAt: Date | string;
  siteId: string | null;
  siteName: string | null;
  invoice: { id: string; invoiceNumber: string; invoiceDate: Date | string } | null;
  supplierInvoice: { status: string; confirmedTotalAmount: number | null } | null;
  paymentVerification: {
    id: string;
    status: string;
    paymentMethod: string;
    amount: number;
    submittedAt: Date | string;
    reviewedAt: Date | string | null;
  } | null;
  paymentTransactions: Array<{
    id: string;
    paymentReference: string;
    status: string;
    amount: number;
    createdAt: Date | string;
  }>;
  advanceTransactions: Array<{
    id: string;
    type: string;
    amount: number;
    reference: string | null;
    createdAt: Date | string;
  }>;
  activeReservationAmount: number;
  items: BuyerLedgerSourceOrderItem[];
};

export type BuyerLedgerSourceAdvanceDeposit = {
  id: string;
  referenceNumber: string;
  amount: number;
  status: string; // "PENDING" | "APPROVED" | "REJECTED"
  paymentMethod: string;
  paymentReference: string | null;
  submittedAt: Date | string;
  approvedAt: Date | string | null;
  receiptId: string | null;
  receiptNumber: string | null;
};

export type BuyerLedgerSourceAdvanceAdjustment = {
  id: string;
  type: string; // "ADJUSTMENT" | "REFUND" | "REVERSAL"
  amount: number;
  reference: string | null;
  orderId: string | null;
  orderReference: string | null;
  createdAt: Date | string;
};

export type BuyerLedgerSourceSite = {
  id: string;
  name: string;
};

export type BuyerLedgerInput = {
  orders: BuyerLedgerSourceOrder[];
  advanceDeposits: BuyerLedgerSourceAdvanceDeposit[];
  standaloneAdvanceAdjustments?: BuyerLedgerSourceAdvanceAdjustment[];
  availableAdvanceBalance: number;
  pendingAdvanceBalance: number;
  sites: BuyerLedgerSourceSite[];
};

export type BuyerLedgerOrderPaymentEvent = {
  id: string;
  date: string;
  kind: "DIRECT_BANK" | "GATEWAY" | "ADVANCE_APPLIED" | "ADVANCE_RESERVED" | "REFUND" | "PENDING_PROOF";
  typeLabel: string;
  reference: string;
  mode: string;
  amount: number;
  status: string;
  receiptId: string | null;
  receiptNumber: string | null;
};

export type BuyerLedgerPaymentState = "PAID" | "PARTIAL" | "UNPAID" | "PENDING_VERIFICATION" | "CANCELLED" | "UNCONFIRMED";

export type BuyerLedgerOrderRow = {
  orderId: string;
  orderReference: string;
  enquiryId: string | null;
  orderNumber: string | null;
  invoiceId: string | null;
  invoiceNumber: string | null;
  createdAt: string;
  siteId: string | null;
  siteName: string;
  orderStatus: string;
  paymentStatus: string;
  paymentState: BuyerLedgerPaymentState;
  purchaseAmount: number;
  directPaidAmount: number;
  advanceAppliedAmount: number;
  activeReservedAmount: number;
  settledAmount: number;
  pendingProofAmount: number;
  balanceDue: number;
  isConfirmedOrder: boolean;
  items: Array<{
    id: string;
    productName: string;
    unit: string;
    quantity: number;
    unitPrice: number;
    taxAmount: number | null;
    lineTotal: number;
  }>;
  payments: BuyerLedgerOrderPaymentEvent[];
};

export type BuyerLedgerStatementEntry = {
  id: string;
  date: string;
  sortKey: number;
  reference: string;
  orderId: string | null;
  orderReference: string | null;
  invoiceNumber: string | null;
  particulars: string;
  entryType: "PURCHASE" | "DIRECT_PAYMENT" | "GATEWAY_PAYMENT" | "ADVANCE_DEPOSIT" | "REFUND" | "REVERSAL" | "ADJUSTMENT";
  mode: string;
  siteName: string;
  debitAmount: number;
  creditAmount: number;
  runningBalance: number;
  statusBadge: string;
  receiptId: string | null;
  receiptNumber: string | null;
};

export type BuyerLedgerSummary = {
  totalPurchases: number;
  totalPaidDirect: number;
  totalAdvanceDeposits: number;
  totalPaidToBuildohub: number;
  totalSettledOnOrders: number;
  totalAdvanceApplied: number;
  totalBalanceDue: number;
  availableAdvanceBalance: number;
  pendingAdvanceBalance: number;
  pendingOrderVerificationAmount: number;
  orderCount: number;
};

export type BuyerLedgerResponse = {
  summary: BuyerLedgerSummary;
  orders: BuyerLedgerOrderRow[];
  statement: BuyerLedgerStatementEntry[];
  sites: BuyerLedgerSourceSite[];
  appliedFilters: Required<Pick<BuyerLedgerFilters, "siteId" | "paymentStatus" | "includeUnconfirmed">> & {
    dateFrom: string | null;
    dateTo: string | null;
    search: string;
  };
};

function toIsoString(val: Date | string | null | undefined): string {
  if (!val) return new Date(0).toISOString();
  return new Date(val).toISOString();
}

function parseDateBoundary(value: string | undefined, endOfDay: boolean): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const iso = trimmed.length === 10 ? `${trimmed}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}Z` : trimmed;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function isWithinDateRange(dateValue: Date | string, fromMs: number | null, toMs: number | null): boolean {
  const ts = new Date(dateValue).getTime();
  if (fromMs !== null && ts < fromMs) return false;
  if (toMs !== null && ts > toMs) return false;
  return true;
}

function resolveOrderReference(order: Pick<BuyerLedgerSourceOrder, "id" | "orderNumber" | "enquiryId">): string {
  return order.orderNumber || order.enquiryId || order.id;
}

function matchesSearch(haystacks: Array<string | null | undefined>, query: string): boolean {
  if (!query) return true;
  const needle = query.toLowerCase();
  return haystacks.some((val) => val && val.toLowerCase().includes(needle));
}

/**
 * Computes the complete buyer account ledger from authoritative database
 * sources without duplicating advance wallet top-ups vs. advance order
 * settlements in the Buildohub payment summary or running statement.
 */
export function buildBuyerLedger(input: BuyerLedgerInput, filters: BuyerLedgerFilters = {}): BuyerLedgerResponse {
  const siteId = filters.siteId && filters.siteId !== "" ? filters.siteId : "all";
  const paymentStatusFilter = (filters.paymentStatus || "all").toUpperCase();
  const includeUnconfirmed = Boolean(filters.includeUnconfirmed);
  const search = (filters.search ?? "").trim();
  const fromMs = parseDateBoundary(filters.dateFrom, false);
  const toMs = parseDateBoundary(filters.dateTo, true);

  const orderRows: BuyerLedgerOrderRow[] = [];
  const rawStatementEntries: Array<Omit<BuyerLedgerStatementEntry, "runningBalance">> = [];

  for (const order of input.orders) {
    const isCancelled = order.status === "CANCELLED";
    const isPlaced = order.status === "PLACED";
    const isConfirmedOrder = !isCancelled && !isPlaced;

    if (!includeUnconfirmed && !isConfirmedOrder) {
      continue;
    }

    if (siteId !== "all" && (order.siteId ?? "unassigned") !== siteId) {
      continue;
    }

    if (!isWithinDateRange(order.createdAt, fromMs, toMs)) {
      continue;
    }

    const orderRef = resolveOrderReference(order);
    const siteName = order.siteName?.trim() || "Unassigned";
    const invoiceNumber = order.invoice?.invoiceNumber ?? null;

    // Purchase amount mirrors order-outstanding.ts: SupplierInvoice.confirmedTotalAmount
    // (if CONFIRMED) -> Order.finalPayableAmount -> Order.totalAmount.
    // Cancelled orders carry 0 active payable obligation.
    let purchaseAmount = 0;
    if (!isCancelled) {
      const preConfirmationEstimate =
        order.finalPayableAmount != null ? Number(order.finalPayableAmount) : Number(order.totalAmount ?? 0);
      const supplierInvoiceStatus =
        order.supplierInvoice?.status === "CONFIRMED"
          ? "CONFIRMED"
          : order.supplierInvoice?.status === "REJECTED"
            ? "REJECTED"
            : "PENDING_REVIEW";
      purchaseAmount = resolveOrderFinalPayableAmount(preConfirmationEstimate, {
        status: supplierInvoiceStatus,
        confirmedTotalAmount: order.supplierInvoice?.confirmedTotalAmount ?? null,
      }).amount;
      purchaseAmount = roundCurrency(purchaseAmount);
    }

    const paymentEvents: BuyerLedgerOrderPaymentEvent[] = [];
    let directPaidAmount = 0;
    let pendingProofAmount = 0;

    if (order.paymentVerification) {
      const pv = order.paymentVerification;
      const pvAmt = roundCurrency(pv.amount);
      const pvDate = toIsoString(pv.reviewedAt ?? pv.submittedAt);
      if (pv.status === "APPROVED") {
        directPaidAmount = roundCurrency(directPaidAmount + pvAmt);
        paymentEvents.push({
          id: `pv-${pv.id}`,
          date: pvDate,
          kind: "DIRECT_BANK",
          typeLabel: "Bank Transfer Approved",
          reference: orderRef,
          mode: pv.paymentMethod,
          amount: pvAmt,
          status: "APPROVED",
          receiptId: null,
          receiptNumber: null,
        });
        rawStatementEntries.push({
          id: `stmt-pv-${pv.id}`,
          date: pvDate,
          sortKey: new Date(pvDate).getTime(),
          reference: orderRef,
          orderId: order.id,
          orderReference: orderRef,
          invoiceNumber,
          particulars: `Payment Received — Order ${orderRef}`,
          entryType: "DIRECT_PAYMENT",
          mode: pv.paymentMethod,
          siteName,
          debitAmount: 0,
          creditAmount: pvAmt,
          statusBadge: "Verified",
          receiptId: null,
          receiptNumber: null,
        });
      } else if (pv.status === "PENDING") {
        pendingProofAmount = roundCurrency(pendingProofAmount + pvAmt);
        paymentEvents.push({
          id: `pv-${pv.id}`,
          date: toIsoString(pv.submittedAt),
          kind: "PENDING_PROOF",
          typeLabel: "Payment Proof Submitted",
          reference: orderRef,
          mode: pv.paymentMethod,
          amount: pvAmt,
          status: "PENDING",
          receiptId: null,
          receiptNumber: null,
        });
      }
    }

    for (const txn of order.paymentTransactions) {
      const txnDate = toIsoString(txn.createdAt);
      const txnAmt = roundCurrency(txn.amount);
      if (txn.status === "SUCCESS") {
        directPaidAmount = roundCurrency(directPaidAmount + txnAmt);
        paymentEvents.push({
          id: `pt-${txn.id}`,
          date: txnDate,
          kind: "GATEWAY",
          typeLabel: "Online Payment",
          reference: txn.paymentReference,
          mode: "ICICI Gateway",
          amount: txnAmt,
          status: "SUCCESS",
          receiptId: null,
          receiptNumber: null,
        });
        rawStatementEntries.push({
          id: `stmt-pt-${txn.id}`,
          date: txnDate,
          sortKey: new Date(txnDate).getTime(),
          reference: txn.paymentReference,
          orderId: order.id,
          orderReference: orderRef,
          invoiceNumber,
          particulars: `Online Payment — Order ${orderRef}`,
          entryType: "GATEWAY_PAYMENT",
          mode: "ICICI Gateway",
          siteName,
          debitAmount: 0,
          creditAmount: txnAmt,
          statusBadge: "Paid",
          receiptId: null,
          receiptNumber: null,
        });
      } else if (txn.status === "REFUNDED") {
        directPaidAmount = roundCurrency(directPaidAmount - txnAmt);
        paymentEvents.push({
          id: `pt-${txn.id}`,
          date: txnDate,
          kind: "REFUND",
          typeLabel: "Gateway Refund",
          reference: txn.paymentReference,
          mode: "ICICI Gateway",
          amount: txnAmt,
          status: "REFUNDED",
          receiptId: null,
          receiptNumber: null,
        });
        rawStatementEntries.push({
          id: `stmt-pt-ref-${txn.id}`,
          date: txnDate,
          sortKey: new Date(txnDate).getTime(),
          reference: txn.paymentReference,
          orderId: order.id,
          orderReference: orderRef,
          invoiceNumber,
          particulars: `Payment Refund — Order ${orderRef}`,
          entryType: "REFUND",
          mode: "ICICI Gateway",
          siteName,
          debitAmount: txnAmt,
          creditAmount: 0,
          statusBadge: "Refunded",
          receiptId: null,
          receiptNumber: null,
        });
      }
    }

    let advanceAppliedAmount = 0;
    for (const adv of order.advanceTransactions) {
      const amt = roundCurrency(adv.amount);
      const advDate = toIsoString(adv.createdAt);
      if (adv.type === "ORDER_PAYMENT") {
        advanceAppliedAmount = roundCurrency(advanceAppliedAmount + amt);
        paymentEvents.push({
          id: `adv-${adv.id}`,
          date: advDate,
          kind: "ADVANCE_APPLIED",
          typeLabel: "Advance Wallet Applied",
          reference: adv.reference || orderRef,
          mode: "Advance Balance",
          amount: amt,
          status: "SETTLED",
          receiptId: null,
          receiptNumber: null,
        });
      } else if (adv.type === "REFUND" || adv.type === "REVERSAL") {
        advanceAppliedAmount = roundCurrency(advanceAppliedAmount - amt);
        paymentEvents.push({
          id: `adv-${adv.id}`,
          date: advDate,
          kind: "REFUND",
          typeLabel: adv.type === "REFUND" ? "Advance Refund" : "Advance Reversal",
          reference: adv.reference || orderRef,
          mode: "Advance Balance",
          amount: amt,
          status: adv.type,
          receiptId: null,
          receiptNumber: null,
        });
      }
    }

    const activeReservedAmount = roundCurrency(order.activeReservationAmount ?? 0);
    if (activeReservedAmount > 0) {
      paymentEvents.push({
        id: `adv-res-${order.id}`,
        date: toIsoString(order.createdAt),
        kind: "ADVANCE_RESERVED",
        typeLabel: "Advance Reserved (Pending Settlement)",
        reference: orderRef,
        mode: "Advance Balance",
        amount: activeReservedAmount,
        status: "RESERVED",
        receiptId: null,
        receiptNumber: null,
      });
    }

    const settledAmount = roundCurrency(Math.max(0, directPaidAmount + Math.max(0, advanceAppliedAmount)));
    const effectiveAppliedTowardBalance = roundCurrency(settledAmount + activeReservedAmount);
    const balanceDue = isCancelled ? 0 : roundCurrency(Math.max(0, purchaseAmount - effectiveAppliedTowardBalance));

    let paymentState: BuyerLedgerPaymentState;
    if (isCancelled) {
      paymentState = "CANCELLED";
    } else if (isPlaced) {
      paymentState = "UNCONFIRMED";
    } else if (balanceDue <= 0.01) {
      paymentState = "PAID";
    } else if (pendingProofAmount > 0) {
      paymentState = "PENDING_VERIFICATION";
    } else if (effectiveAppliedTowardBalance > 0) {
      paymentState = "PARTIAL";
    } else {
      paymentState = "UNPAID";
    }

    if (paymentStatusFilter !== "ALL" && paymentState !== paymentStatusFilter) {
      continue;
    }

    const orderDate = toIsoString(order.createdAt);
    const itemNames = order.items.map((it) => it.productName);
    if (
      !matchesSearch(
        [order.orderNumber, order.enquiryId, invoiceNumber, siteName, ...itemNames],
        search,
      )
    ) {
      continue;
    }

    if (!isCancelled && isConfirmedOrder) {
      rawStatementEntries.push({
        id: `stmt-ord-${order.id}`,
        date: orderDate,
        sortKey: new Date(orderDate).getTime(),
        reference: orderRef,
        orderId: order.id,
        orderReference: orderRef,
        invoiceNumber,
        particulars: invoiceNumber ? `Order Purchase (${invoiceNumber})` : `Order Purchase (${orderRef})`,
        entryType: "PURCHASE",
        mode: order.paymentMethod,
        siteName,
        debitAmount: purchaseAmount,
        creditAmount: 0,
        statusBadge: order.status,
        receiptId: null,
        receiptNumber: null,
      });
    }

    paymentEvents.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    orderRows.push({
      orderId: order.id,
      orderReference: orderRef,
      enquiryId: order.enquiryId,
      orderNumber: order.orderNumber,
      invoiceId: order.invoice?.id ?? null,
      invoiceNumber,
      createdAt: orderDate,
      siteId: order.siteId,
      siteName,
      orderStatus: order.status,
      paymentStatus: order.paymentStatus,
      paymentState,
      purchaseAmount,
      directPaidAmount: roundCurrency(directPaidAmount),
      advanceAppliedAmount: roundCurrency(Math.max(0, advanceAppliedAmount)),
      activeReservedAmount,
      settledAmount,
      pendingProofAmount,
      balanceDue,
      isConfirmedOrder,
      items: order.items.map((item) => ({
        id: item.id,
        productName: item.productName,
        unit: item.unit,
        quantity: item.quantity,
        unitPrice: roundCurrency(item.unitPrice),
        taxAmount: item.taxAmount == null ? null : roundCurrency(item.taxAmount),
        lineTotal: roundCurrency(item.unitPrice * item.quantity + (item.taxAmount ?? 0)),
      })),
      payments: paymentEvents,
    });
  }

  // Advance wallet deposits paid directly to Buildohub (counted under All Sites,
  // or when not narrowing to a single order-level payment status).
  let totalAdvanceDeposits = 0;
  const includeWalletDeposits = siteId === "all" && paymentStatusFilter === "ALL";

  if (includeWalletDeposits) {
    for (const dep of input.advanceDeposits) {
      if (dep.status !== "APPROVED") continue;
      const depDate = toIsoString(dep.approvedAt ?? dep.submittedAt);
      if (!isWithinDateRange(depDate, fromMs, toMs)) continue;
      if (!matchesSearch([dep.referenceNumber, dep.paymentReference, dep.receiptNumber, "Advance Deposit"], search)) {
        continue;
      }

      const amt = roundCurrency(dep.amount);
      totalAdvanceDeposits = roundCurrency(totalAdvanceDeposits + amt);
      rawStatementEntries.push({
        id: `stmt-dep-${dep.id}`,
        date: depDate,
        sortKey: new Date(depDate).getTime(),
        reference: dep.receiptNumber || dep.referenceNumber,
        orderId: null,
        orderReference: null,
        invoiceNumber: null,
        particulars: dep.receiptNumber
          ? `Advance Paid to Buildohub (${dep.referenceNumber} · ${dep.receiptNumber})`
          : `Advance Paid to Buildohub (${dep.referenceNumber})`,
        entryType: "ADVANCE_DEPOSIT",
        mode: dep.paymentMethod,
        siteName: "Buildohub Advance Wallet",
        debitAmount: 0,
        creditAmount: amt,
        statusBadge: "Approved",
        receiptId: dep.receiptId,
        receiptNumber: dep.receiptNumber,
      });
    }

    for (const adj of input.standaloneAdvanceAdjustments ?? []) {
      if (!isWithinDateRange(adj.createdAt, fromMs, toMs)) continue;
      if (!matchesSearch([adj.reference, adj.orderReference, adj.type], search)) continue;
      const amt = roundCurrency(adj.amount);
      const adjDate = toIsoString(adj.createdAt);
      const isDebitAdjustment = adj.type === "REVERSAL";
      const entryType =
        adj.type === "REFUND" ? "REFUND" : adj.type === "REVERSAL" ? "REVERSAL" : "ADJUSTMENT";

      rawStatementEntries.push({
        id: `stmt-adj-${adj.id}`,
        date: adjDate,
        sortKey: new Date(adjDate).getTime(),
        reference: adj.reference || adj.orderReference || adj.type,
        orderId: adj.orderId,
        orderReference: adj.orderReference,
        invoiceNumber: null,
        particulars: `${adj.type === "REFUND" ? "Advance Refund" : adj.type === "REVERSAL" ? "Transaction Reversal" : "Account Adjustment"}${adj.reference ? ` (${adj.reference})` : ""}`,
        entryType,
        mode: "Advance Balance",
        siteName: "Buildohub Advance Wallet",
        debitAmount: isDebitAdjustment ? amt : 0,
        creditAmount: isDebitAdjustment ? 0 : amt,
        statusBadge: adj.type,
        receiptId: null,
        receiptNumber: null,
      });
    }
  }

  // Sort chronological oldest-first so running balance computes accurately top-to-bottom.
  rawStatementEntries.sort((a, b) => a.sortKey - b.sortKey);

  let running = 0;
  const statement: BuyerLedgerStatementEntry[] = rawStatementEntries.map((entry) => {
    running = roundCurrency(running + entry.debitAmount - entry.creditAmount);
    return {
      ...entry,
      runningBalance: running,
    };
  });

  // Order rows displayed newest-first for operational clarity
  orderRows.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const confirmedRows = orderRows.filter((o) => o.isConfirmedOrder);
  const totalPurchases = roundCurrency(confirmedRows.reduce((s, r) => s + r.purchaseAmount, 0));
  const totalPaidDirect = roundCurrency(confirmedRows.reduce((s, r) => s + r.directPaidAmount, 0));
  const totalAdvanceApplied = roundCurrency(confirmedRows.reduce((s, r) => s + r.advanceAppliedAmount, 0));
  const totalSettledOnOrders = roundCurrency(confirmedRows.reduce((s, r) => s + r.settledAmount, 0));
  const totalBalanceDue = roundCurrency(confirmedRows.reduce((s, r) => s + r.balanceDue, 0));
  const pendingOrderVerificationAmount = roundCurrency(confirmedRows.reduce((s, r) => s + r.pendingProofAmount, 0));
  const totalPaidToBuildohub = roundCurrency(totalPaidDirect + totalAdvanceDeposits);

  return {
    summary: {
      totalPurchases,
      totalPaidDirect,
      totalAdvanceDeposits,
      totalPaidToBuildohub,
      totalSettledOnOrders,
      totalAdvanceApplied,
      totalBalanceDue,
      availableAdvanceBalance: roundCurrency(input.availableAdvanceBalance),
      pendingAdvanceBalance: roundCurrency(input.pendingAdvanceBalance),
      pendingOrderVerificationAmount,
      orderCount: orderRows.length,
    },
    orders: orderRows,
    statement,
    sites: input.sites,
    appliedFilters: {
      siteId,
      paymentStatus: paymentStatusFilter,
      includeUnconfirmed,
      dateFrom: filters.dateFrom ?? null,
      dateTo: filters.dateTo ?? null,
      search,
    },
  };
}

function escapeCsv(value: string | number | null | undefined): string {
  const str = String(value ?? "");
  if (str.includes(",") || str.includes('"') || str.includes("\n")) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function serializeBuyerLedgerCsv(ledger: BuyerLedgerResponse): string {
  const lines: string[] = [];

  lines.push("BUILDOHUB BUYER ACCOUNT LEDGER");
  lines.push(`Total Purchases,${ledger.summary.totalPurchases.toFixed(2)}`);
  lines.push(`Direct Order Payments,${ledger.summary.totalPaidDirect.toFixed(2)}`);
  lines.push(`Advance Deposits Paid,${ledger.summary.totalAdvanceDeposits.toFixed(2)}`);
  lines.push(`Total Paid to Buildohub,${ledger.summary.totalPaidToBuildohub.toFixed(2)}`);
  lines.push(`Advance Applied to Orders,${ledger.summary.totalAdvanceApplied.toFixed(2)}`);
  lines.push(`Balance Due,${ledger.summary.totalBalanceDue.toFixed(2)}`);
  lines.push(`Available Advance Balance,${ledger.summary.availableAdvanceBalance.toFixed(2)}`);
  lines.push("");

  lines.push("ORDER-WISE PURCHASES & PAYMENTS");
  lines.push(
    [
      "Date",
      "Order Reference",
      "Invoice Number",
      "Site",
      "Order Status",
      "Payment State",
      "Purchase Amount",
      "Direct Paid",
      "Advance Applied",
      "Total Settled",
      "Balance Due",
    ].join(","),
  );

  for (const row of ledger.orders) {
    lines.push(
      [
        escapeCsv(new Date(row.createdAt).toLocaleDateString("en-IN")),
        escapeCsv(row.orderReference),
        escapeCsv(row.invoiceNumber ?? "-"),
        escapeCsv(row.siteName),
        escapeCsv(row.orderStatus),
        escapeCsv(row.paymentState),
        row.purchaseAmount.toFixed(2),
        row.directPaidAmount.toFixed(2),
        row.advanceAppliedAmount.toFixed(2),
        row.settledAmount.toFixed(2),
        row.balanceDue.toFixed(2),
      ].join(","),
    );
  }

  lines.push("");
  lines.push("CHRONOLOGICAL STATEMENT (DEBIT / CREDIT)");
  lines.push(["Date", "Reference", "Invoice", "Particulars", "Site", "Mode", "Debit", "Credit", "Running Balance"].join(","));

  for (const entry of ledger.statement) {
    lines.push(
      [
        escapeCsv(new Date(entry.date).toLocaleDateString("en-IN")),
        escapeCsv(entry.reference),
        escapeCsv(entry.invoiceNumber ?? "-"),
        escapeCsv(entry.particulars),
        escapeCsv(entry.siteName),
        escapeCsv(entry.mode),
        entry.debitAmount.toFixed(2),
        entry.creditAmount.toFixed(2),
        entry.runningBalance.toFixed(2),
      ].join(","),
    );
  }

  return lines.join("\n");
}

export function formatLedgerMoney(amount: number): string {
  return formatCurrency(amount);
}

