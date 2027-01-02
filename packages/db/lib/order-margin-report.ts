// Shared admin order-margin report builder, masking, and CSV serializer.
//
// Computes margin per order BOTH excluding GST and including GST:
//   - ACTUAL    : active Buyer Invoice (GENERATED) paired with CONFIRMED SupplierInvoice.
//                 Uses supplierConfirmed* payable fields when set, falling back to
//                 confirmed* fields on legacy rows (flagged via usesLegacySupplierFallback).
//   - ESTIMATED : pre-invoice Order snapshot using OrderItem.unitPrice vs
//                 OrderItem.supplierUnitPrice (+ order-level freight/loading/unloading/other).
//                 GST & incl.-GST values remain null when Order.taxAmount / finalPayableAmount
//                 are absent (never fabricated).

import { parseSelectedOrderIdsParam } from "./supplier-rates-report";

export type OrderMarginSource = "ACTUAL" | "ESTIMATED";

export const ORDER_MARGIN_REPORT_FIELDS = [
  { key: "orderRef", label: "Order Ref", defaultEnabled: true },
  { key: "orderDate", label: "Order Date", defaultEnabled: true },
  { key: "orderStatus", label: "Status", defaultEnabled: true },
  { key: "marginSource", label: "Basis", defaultEnabled: true },
  { key: "invoiceNumber", label: "Buyer Invoice #", defaultEnabled: true },
  { key: "supplierInvoiceNumber", label: "Supplier Invoice #", defaultEnabled: false },
  { key: "buyerName", label: "Buyer", defaultEnabled: true },
  { key: "supplierName", label: "Supplier", defaultEnabled: true },
  { key: "buyerExclGst", label: "Buyer Excl. GST", defaultEnabled: true },
  { key: "supplierExclGst", label: "Supplier Excl. GST", defaultEnabled: true },
  { key: "marginExclGst", label: "Margin Excl. GST", defaultEnabled: true },
  { key: "marginPctExclGst", label: "Margin % (Excl.)", defaultEnabled: true },
  { key: "buyerGst", label: "Buyer GST", defaultEnabled: false },
  { key: "supplierGst", label: "Supplier GST", defaultEnabled: false },
  { key: "gstDelta", label: "GST Delta", defaultEnabled: true },
  { key: "buyerInclGst", label: "Buyer Incl. GST", defaultEnabled: true },
  { key: "supplierInclGst", label: "Supplier Incl. GST", defaultEnabled: true },
  { key: "marginInclGst", label: "Margin Incl. GST", defaultEnabled: true },
  { key: "marginPctInclGst", label: "Margin % (Incl.)", defaultEnabled: true },
] as const;

export type OrderMarginFieldKey = (typeof ORDER_MARGIN_REPORT_FIELDS)[number]["key"];

export const DEFAULT_ORDER_MARGIN_FIELDS: OrderMarginFieldKey[] = ORDER_MARGIN_REPORT_FIELDS
  .filter((f) => f.defaultEnabled)
  .map((f) => f.key);

export type OrderMarginOptions = {
  maskSupplier?: boolean;
  maskBuyer?: boolean;
  selectedOrderIds?: string[] | null;
  fields?: OrderMarginFieldKey[] | null;
};

export type OrderMarginSourceRecord = {
  id: string;
  enquiryId?: string | null;
  orderNumber?: string | null;
  status: string;
  createdAt: Date | string;
  userId: string;
  user?: { id?: string | null; name?: string | null; email?: string | null } | null;
  selectedSupplierId?: string | null;
  selectedSupplier?: { id?: string | null; companyName?: string | null } | null;
  totalAmount: unknown;
  taxAmount?: unknown;
  finalPayableAmount?: unknown;
  freightCharges?: unknown;
  loadingCharges?: unknown;
  unloadingCharges?: unknown;
  otherCharges?: unknown;
  items: Array<{
    id: string;
    quantity: number;
    unitPrice: unknown;
    supplierUnitPrice?: unknown;
    taxRatePercent?: unknown;
    supplier?: { id?: string | null; companyName?: string | null } | null;
  }>;
  invoice?: {
    id: string;
    invoiceNumber: string;
    status: string;
    subtotal: unknown;
    taxableValue?: unknown;
    taxAmount: unknown;
    totalAmount: unknown;
    roundingAdjustment?: unknown;
  } | null;
  supplierInvoice?: {
    id: string;
    status: string;
    supplierInvoiceNumber?: string | null;
    confirmedTaxableValue?: unknown;
    confirmedTaxAmount?: unknown;
    confirmedTotalAmount?: unknown;
    supplierConfirmedTaxableValue?: unknown;
    supplierConfirmedTaxAmount?: unknown;
    supplierConfirmedTotalAmount?: unknown;
  } | null;
};

export type OrderMarginOrderSummary = {
  id: string;
  orderRef: string;
  status: string;
  marginSource: OrderMarginSource;
  createdAt: string;
  buyerName: string;
  supplierName: string;
  marginExclGst: number | null;
  marginInclGst: number | null;
};

export type OrderMarginRow = {
  orderId: string;
  orderRef: string;
  orderDate: string;
  orderStatus: string;
  marginSource: OrderMarginSource;
  usesLegacySupplierFallback: boolean;
  missingSupplierPricing: boolean;
  invoiceNumber: string | null;
  supplierInvoiceNumber: string | null;
  buyerName: string;
  supplierName: string;
  buyerExclGst: number | null;
  supplierExclGst: number | null;
  marginExclGst: number | null;
  marginPctExclGst: number | null;
  buyerGst: number | null;
  supplierGst: number | null;
  gstDelta: number | null;
  buyerInclGst: number | null;
  supplierInclGst: number | null;
  marginInclGst: number | null;
  marginPctInclGst: number | null;
};

export type OrderMarginTotals = {
  totalOrdersCount: number;
  selectedOrdersCount: number;
  actualOrdersCount: number;
  estimatedOrdersCount: number;
  totalBuyerExclGst: number;
  totalSupplierExclGst: number;
  totalMarginExclGst: number;
  blendedMarginPctExclGst: number | null;
  gstOrdersCount: number;
  totalBuyerGst: number;
  totalSupplierGst: number;
  totalGstDelta: number;
  totalBuyerInclGst: number;
  totalSupplierInclGst: number;
  totalMarginInclGst: number;
  blendedMarginPctInclGst: number | null;
};

export type OrderMarginReportResult = {
  orders: OrderMarginOrderSummary[];
  rows: OrderMarginRow[];
  selectedFields: OrderMarginFieldKey[];
  totals: OrderMarginTotals;
};

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function toNum(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(String(value));
  return Number.isFinite(n) ? n : null;
}

function pct(margin: number | null, base: number | null): number | null {
  if (margin === null || base === null || base <= 0) return null;
  return round2((margin / base) * 100);
}

function formatDateDisplay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

function escapeCsvCell(raw: string | number | null | undefined): string {
  const str = raw === null || raw === undefined ? "" : String(raw);
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function parseSelectedMarginFieldsParam(raw?: string | null): OrderMarginFieldKey[] {
  if (!raw || !raw.trim()) return [...DEFAULT_ORDER_MARGIN_FIELDS];
  const valid = new Set<string>(ORDER_MARGIN_REPORT_FIELDS.map((f) => f.key));
  const picked = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part): part is OrderMarginFieldKey => valid.has(part));
  const ordered = ORDER_MARGIN_REPORT_FIELDS.map((f) => f.key).filter((k) => picked.includes(k));
  return ordered.length > 0 ? ordered : [...DEFAULT_ORDER_MARGIN_FIELDS];
}

export function computeOrderMarginRow(
  order: OrderMarginSourceRecord,
  helpers: { buyerName: string; supplierName: string }
): OrderMarginRow {
  const orderRef = order.orderNumber || order.enquiryId || order.id;
  const orderDate =
    order.createdAt instanceof Date ? order.createdAt.toISOString() : new Date(order.createdAt).toISOString();

  const activeInvoice = order.invoice && order.invoice.status === "GENERATED" ? order.invoice : null;
  const confirmedSi =
    order.supplierInvoice && order.supplierInvoice.status === "CONFIRMED" ? order.supplierInvoice : null;

  if (activeInvoice && confirmedSi) {
    const buyerExclGst = round2(toNum(activeInvoice.taxableValue) ?? toNum(activeInvoice.subtotal) ?? 0);
    const buyerGst = toNum(activeInvoice.taxAmount);
    const buyerInclGst = toNum(activeInvoice.totalAmount);

    const hasExplicitSupplierPayable =
      confirmedSi.supplierConfirmedTaxableValue !== null &&
      confirmedSi.supplierConfirmedTaxableValue !== undefined;

    const supplierExclGst = round2(
      toNum(confirmedSi.supplierConfirmedTaxableValue) ?? toNum(confirmedSi.confirmedTaxableValue) ?? 0
    );
    const supplierGst =
      toNum(confirmedSi.supplierConfirmedTaxAmount) ?? toNum(confirmedSi.confirmedTaxAmount);
    const supplierInclGst =
      toNum(confirmedSi.supplierConfirmedTotalAmount) ?? toNum(confirmedSi.confirmedTotalAmount);

    const marginExclGst = round2(buyerExclGst - supplierExclGst);
    const gstDelta = buyerGst !== null && supplierGst !== null ? round2(buyerGst - supplierGst) : null;
    const marginInclGst =
      buyerInclGst !== null && supplierInclGst !== null ? round2(buyerInclGst - supplierInclGst) : null;

    return {
      orderId: order.id,
      orderRef,
      orderDate,
      orderStatus: order.status,
      marginSource: "ACTUAL",
      usesLegacySupplierFallback: !hasExplicitSupplierPayable,
      missingSupplierPricing: false,
      invoiceNumber: activeInvoice.invoiceNumber,
      supplierInvoiceNumber: confirmedSi.supplierInvoiceNumber ?? null,
      buyerName: helpers.buyerName,
      supplierName: helpers.supplierName,
      buyerExclGst,
      supplierExclGst,
      marginExclGst,
      marginPctExclGst: pct(marginExclGst, buyerExclGst),
      buyerGst: buyerGst !== null ? round2(buyerGst) : null,
      supplierGst: supplierGst !== null ? round2(supplierGst) : null,
      gstDelta,
      buyerInclGst: buyerInclGst !== null ? round2(buyerInclGst) : null,
      supplierInclGst: supplierInclGst !== null ? round2(supplierInclGst) : null,
      marginInclGst,
      marginPctInclGst: pct(marginInclGst, buyerInclGst),
    };
  }

  // ESTIMATED path (pre-invoice order snapshot)
  const charges =
    (toNum(order.freightCharges) ?? 0) +
    (toNum(order.loadingCharges) ?? 0) +
    (toNum(order.unloadingCharges) ?? 0) +
    (toNum(order.otherCharges) ?? 0);

  const hasItems = order.items.length > 0;
  let buyerItemsExcl = 0;
  let supplierItemsExcl = 0;
  let missingSupplierPricing = false;
  let allItemsHaveTaxRate = hasItems;
  let buyerItemsGst = 0;
  let supplierItemsGst = 0;

  for (const item of order.items) {
    const qty = Number(item.quantity) || 0;
    const buyerUnit = toNum(item.unitPrice) ?? 0;
    const rawSupUnit = toNum(item.supplierUnitPrice);
    if (rawSupUnit === null) missingSupplierPricing = true;
    const supUnit = rawSupUnit ?? buyerUnit;

    const bLine = buyerUnit * qty;
    const sLine = supUnit * qty;
    buyerItemsExcl += bLine;
    supplierItemsExcl += sLine;

    const rate = toNum(item.taxRatePercent);
    if (rate === null) {
      allItemsHaveTaxRate = false;
    } else {
      buyerItemsGst += (bLine * rate) / 100;
      supplierItemsGst += (sLine * rate) / 100;
    }
  }

  const buyerExclGst = round2((hasItems ? buyerItemsExcl : (toNum(order.totalAmount) ?? 0)) + charges);
  const supplierExclGst = round2((hasItems ? supplierItemsExcl : (toNum(order.totalAmount) ?? 0)) + charges);
  const marginExclGst = round2(buyerExclGst - supplierExclGst);

  const orderTaxAmount = toNum(order.taxAmount);
  const orderFinalPayable = toNum(order.finalPayableAmount);

  let buyerGst: number | null = null;
  let supplierGst: number | null = null;
  let buyerInclGst: number | null = null;
  let supplierInclGst: number | null = null;

  if (orderTaxAmount !== null && orderFinalPayable !== null) {
    buyerGst = round2(orderTaxAmount);
    buyerInclGst = round2(orderFinalPayable);

    if (allItemsHaveTaxRate) {
      const chargeGst = Math.max(0, round2(orderTaxAmount - buyerItemsGst));
      supplierGst = round2(supplierItemsGst + chargeGst);
    } else if (buyerExclGst > 0) {
      const effectiveRate = orderTaxAmount / buyerExclGst;
      supplierGst = round2(supplierExclGst * effectiveRate);
    }

    if (supplierGst !== null) {
      supplierInclGst = round2(supplierExclGst + supplierGst);
    }
  }

  const gstDelta = buyerGst !== null && supplierGst !== null ? round2(buyerGst - supplierGst) : null;
  const marginInclGst =
    buyerInclGst !== null && supplierInclGst !== null ? round2(buyerInclGst - supplierInclGst) : null;

  return {
    orderId: order.id,
    orderRef,
    orderDate,
    orderStatus: order.status,
    marginSource: "ESTIMATED",
    usesLegacySupplierFallback: false,
    missingSupplierPricing,
    invoiceNumber: activeInvoice?.invoiceNumber ?? null,
    supplierInvoiceNumber: confirmedSi?.supplierInvoiceNumber ?? null,
    buyerName: helpers.buyerName,
    supplierName: helpers.supplierName,
    buyerExclGst,
    supplierExclGst,
    marginExclGst,
    marginPctExclGst: pct(marginExclGst, buyerExclGst),
    buyerGst,
    supplierGst,
    gstDelta,
    buyerInclGst,
    supplierInclGst,
    marginInclGst,
    marginPctInclGst: pct(marginInclGst, buyerInclGst),
  };
}

export function buildOrderMarginReportData(
  sourceOrders: OrderMarginSourceRecord[],
  options: OrderMarginOptions = {}
): OrderMarginReportResult {
  const maskSupplier = Boolean(options.maskSupplier);
  const maskBuyer = Boolean(options.maskBuyer);
  const selectedIdSet =
    options.selectedOrderIds !== undefined && options.selectedOrderIds !== null
      ? new Set(options.selectedOrderIds)
      : null;
  const selectedFields =
    Array.isArray(options.fields) && options.fields.length > 0
      ? ORDER_MARGIN_REPORT_FIELDS.map((f) => f.key).filter((k) => options.fields!.includes(k))
      : [...DEFAULT_ORDER_MARGIN_FIELDS];

  const buyerAliasById = new Map<string, string>();
  const supplierAliasById = new Map<string, string>();

  const resolveBuyerName = (order: OrderMarginSourceRecord): string => {
    const rawName = order.user?.name?.trim() || order.user?.email?.trim() || "Unknown Buyer";
    if (!maskBuyer) return rawName;
    const key = order.userId || rawName;
    let alias = buyerAliasById.get(key);
    if (!alias) {
      alias = `Buyer ${buyerAliasById.size + 1}`;
      buyerAliasById.set(key, alias);
    }
    return alias;
  };

  const resolveSupplierName = (order: OrderMarginSourceRecord): string => {
    const primarySupplier =
      order.selectedSupplier ??
      order.items.find((i) => i.supplier?.id || i.supplier?.companyName)?.supplier ??
      null;
    const rawName = primarySupplier?.companyName?.trim() || "Unassigned";
    if (!primarySupplier?.id && rawName === "Unassigned") return rawName;
    if (!maskSupplier) return rawName;
    const key = primarySupplier?.id || rawName;
    let alias = supplierAliasById.get(key);
    if (!alias) {
      alias = `Supplier ${supplierAliasById.size + 1}`;
      supplierAliasById.set(key, alias);
    }
    return alias;
  };

  const orders: OrderMarginOrderSummary[] = [];
  const rows: OrderMarginRow[] = [];

  for (const order of sourceOrders) {
    const buyerName = resolveBuyerName(order);
    const supplierName = resolveSupplierName(order);
    const row = computeOrderMarginRow(order, { buyerName, supplierName });

    orders.push({
      id: row.orderId,
      orderRef: row.orderRef,
      status: row.orderStatus,
      marginSource: row.marginSource,
      createdAt: row.orderDate,
      buyerName: row.buyerName,
      supplierName: row.supplierName,
      marginExclGst: row.marginExclGst,
      marginInclGst: row.marginInclGst,
    });

    if (selectedIdSet === null || selectedIdSet.has(order.id)) {
      rows.push(row);
    }
  }

  let actualOrdersCount = 0;
  let estimatedOrdersCount = 0;
  let totalBuyerExclGst = 0;
  let totalSupplierExclGst = 0;
  let totalMarginExclGst = 0;
  let gstOrdersCount = 0;
  let totalBuyerGst = 0;
  let totalSupplierGst = 0;
  let totalGstDelta = 0;
  let totalBuyerInclGst = 0;
  let totalSupplierInclGst = 0;
  let totalMarginInclGst = 0;

  for (const row of rows) {
    if (row.marginSource === "ACTUAL") actualOrdersCount += 1;
    else estimatedOrdersCount += 1;

    if (row.buyerExclGst !== null) totalBuyerExclGst += row.buyerExclGst;
    if (row.supplierExclGst !== null) totalSupplierExclGst += row.supplierExclGst;
    if (row.marginExclGst !== null) totalMarginExclGst += row.marginExclGst;

    if (row.buyerInclGst !== null && row.supplierInclGst !== null && row.marginInclGst !== null) {
      gstOrdersCount += 1;
      totalBuyerGst += row.buyerGst ?? 0;
      totalSupplierGst += row.supplierGst ?? 0;
      totalGstDelta += row.gstDelta ?? 0;
      totalBuyerInclGst += row.buyerInclGst;
      totalSupplierInclGst += row.supplierInclGst;
      totalMarginInclGst += row.marginInclGst;
    }
  }

  const roundedBuyerExcl = round2(totalBuyerExclGst);
  const roundedSupplierExcl = round2(totalSupplierExclGst);
  const roundedMarginExcl = round2(totalMarginExclGst);
  const roundedBuyerIncl = round2(totalBuyerInclGst);
  const roundedSupplierIncl = round2(totalSupplierInclGst);
  const roundedMarginIncl = round2(totalMarginInclGst);

  return {
    orders,
    rows,
    selectedFields,
    totals: {
      totalOrdersCount: orders.length,
      selectedOrdersCount: rows.length,
      actualOrdersCount,
      estimatedOrdersCount,
      totalBuyerExclGst: roundedBuyerExcl,
      totalSupplierExclGst: roundedSupplierExcl,
      totalMarginExclGst: roundedMarginExcl,
      blendedMarginPctExclGst: pct(roundedMarginExcl, roundedBuyerExcl),
      gstOrdersCount,
      totalBuyerGst: round2(totalBuyerGst),
      totalSupplierGst: round2(totalSupplierGst),
      totalGstDelta: round2(totalGstDelta),
      totalBuyerInclGst: roundedBuyerIncl,
      totalSupplierInclGst: roundedSupplierIncl,
      totalMarginInclGst: roundedMarginIncl,
      blendedMarginPctInclGst: pct(roundedMarginIncl, roundedBuyerIncl),
    },
  };
}

export function formatOrderMarginsCsv(
  report: OrderMarginReportResult,
  fieldsOverride?: OrderMarginFieldKey[]
): string {
  const fields =
    Array.isArray(fieldsOverride) && fieldsOverride.length > 0
      ? fieldsOverride
      : report.selectedFields;

  const headers = fields.map(
    (key) => ORDER_MARGIN_REPORT_FIELDS.find((f) => f.key === key)?.label ?? key
  );

  const lines = [headers.map(escapeCsvCell).join(",")];

  const fmtMoney = (v: number | null) => (v === null ? "" : v.toFixed(2));
  const fmtPct = (v: number | null) => (v === null ? "" : `${v.toFixed(2)}%`);

  for (const row of report.rows) {
    const cells = fields.map((field) => {
      switch (field) {
        case "orderRef":
          return row.orderRef;
        case "orderDate":
          return formatDateDisplay(row.orderDate);
        case "orderStatus":
          return row.orderStatus;
        case "marginSource":
          return row.marginSource === "ACTUAL"
            ? row.usesLegacySupplierFallback
              ? "Actual (Legacy Fallback)"
              : "Actual (Invoiced)"
            : "Estimated (Order)";
        case "invoiceNumber":
          return row.invoiceNumber ?? "";
        case "supplierInvoiceNumber":
          return row.supplierInvoiceNumber ?? "";
        case "buyerName":
          return row.buyerName;
        case "supplierName":
          return row.supplierName;
        case "buyerExclGst":
          return fmtMoney(row.buyerExclGst);
        case "supplierExclGst":
          return fmtMoney(row.supplierExclGst);
        case "marginExclGst":
          return fmtMoney(row.marginExclGst);
        case "marginPctExclGst":
          return fmtPct(row.marginPctExclGst);
        case "buyerGst":
          return fmtMoney(row.buyerGst);
        case "supplierGst":
          return fmtMoney(row.supplierGst);
        case "gstDelta":
          return fmtMoney(row.gstDelta);
        case "buyerInclGst":
          return fmtMoney(row.buyerInclGst);
        case "supplierInclGst":
          return fmtMoney(row.supplierInclGst);
        case "marginInclGst":
          return fmtMoney(row.marginInclGst);
        case "marginPctInclGst":
          return fmtPct(row.marginPctInclGst);
      }
    });
    lines.push(cells.map(escapeCsvCell).join(","));
  }

  // Append totals row when at least one order is included
  if (report.rows.length > 0) {
    const t = report.totals;
    const totalCells = fields.map((field, idx) => {
      if (idx === 0) return `TOTAL (${t.selectedOrdersCount} orders)`;
      switch (field) {
        case "buyerExclGst":
          return fmtMoney(t.totalBuyerExclGst);
        case "supplierExclGst":
          return fmtMoney(t.totalSupplierExclGst);
        case "marginExclGst":
          return fmtMoney(t.totalMarginExclGst);
        case "marginPctExclGst":
          return fmtPct(t.blendedMarginPctExclGst);
        case "buyerGst":
          return fmtMoney(t.totalBuyerGst);
        case "supplierGst":
          return fmtMoney(t.totalSupplierGst);
        case "gstDelta":
          return fmtMoney(t.totalGstDelta);
        case "buyerInclGst":
          return fmtMoney(t.totalBuyerInclGst);
        case "supplierInclGst":
          return fmtMoney(t.totalSupplierInclGst);
        case "marginInclGst":
          return fmtMoney(t.totalMarginInclGst);
        case "marginPctInclGst":
          return fmtPct(t.blendedMarginPctInclGst);
        default:
          return "";
      }
    });
    lines.push(totalCells.map(escapeCsvCell).join(","));
  }

  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

export { parseSelectedOrderIdsParam };

