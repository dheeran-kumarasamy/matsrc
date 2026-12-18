// Shared comparable product-wise supplier rates report builder, field
// customization definitions, buyer/supplier masking, and CSV serializer.

export type RatesReportMode = "supplier" | "buyer-delivered";

export type ReportMaskOptions = {
  maskSupplier?: boolean;
  maskBuyer?: boolean;
  includeCandidateRates?: boolean;
  selectedOrderIds?: string[] | null;
  fields?: SupplierRatesReportFieldKey[] | null;
  reportMode?: RatesReportMode;
};

export const SUPPLIER_RATES_REPORT_FIELDS = [
  { key: "orderRef", label: "Order Ref", defaultEnabled: true },
  { key: "orderDate", label: "Order Date", defaultEnabled: true },
  { key: "orderStatus", label: "Order Status", defaultEnabled: false },
  { key: "buyerName", label: "Buyer Name", defaultEnabled: true },
  { key: "productName", label: "Product", defaultEnabled: true },
  { key: "quantity", label: "Qty & Unit", defaultEnabled: true },
  { key: "supplierColumns", label: "Supplier Rates (Side-by-Side)", defaultEnabled: true },
  { key: "lowestRate", label: "Lowest Rate", defaultEnabled: true },
  { key: "highestRate", label: "Highest Rate", defaultEnabled: true },
  { key: "rateSpread", label: "Rate Spread", defaultEnabled: true },
  { key: "quotedCount", label: "Suppliers Count", defaultEnabled: false },
  { key: "winningSupplier", label: "Selected Supplier", defaultEnabled: true },
  { key: "winningRate", label: "Selected Rate", defaultEnabled: false },
  { key: "buyerRate", label: "Buyer Rate", defaultEnabled: false },
] as const;

export type SupplierRatesReportFieldKey = (typeof SUPPLIER_RATES_REPORT_FIELDS)[number]["key"];

export const DEFAULT_SUPPLIER_RATES_FIELDS: SupplierRatesReportFieldKey[] = SUPPLIER_RATES_REPORT_FIELDS
  .filter((f) => f.defaultEnabled)
  .map((f) => f.key);

export const DEFAULT_BUYER_DELIVERED_RATES_FIELDS: SupplierRatesReportFieldKey[] = [
  "orderRef",
  "orderDate",
  "buyerName",
  "productName",
  "quantity",
  "supplierColumns",
  "lowestRate",
  "highestRate",
  "rateSpread",
  "winningSupplier",
  "winningRate",
];

export type SupplierRatesOrderSource = {
  id: string;
  enquiryId?: string | null;
  orderNumber?: string | null;
  status: string;
  createdAt: Date | string;
  selectedSupplierId?: string | null;
  selectedQuoteId?: string | null;
  userId: string;
  user?: {
    id?: string | null;
    name?: string | null;
    email?: string | null;
  } | null;
  items: Array<{
    id: string;
    productId: string;
    supplierId: string;
    quantity: number;
    unitPrice: unknown;
    supplierUnitPrice?: unknown;
    product?: {
      id?: string;
      name?: string | null;
      unit?: string | null;
    } | null;
    supplier?: {
      id?: string | null;
      companyName?: string | null;
    } | null;
    candidates?: Array<{
      supplierId: string;
      unitPrice: unknown;
      rank?: number;
      status?: string;
      supplier?: {
        id?: string | null;
        companyName?: string | null;
      } | null;
    }> | null;
    supplierQuotes?: Array<{
      id: string;
      supplierId: string;
      lineItemId: string;
      unitPrice: unknown;
      buyerUnitPrice?: unknown;
      freightCharges?: unknown;
      loadingCharges?: unknown;
      unloadingCharges?: unknown;
      otherCharges?: unknown;
      leadTimeDays?: number | null;
      status: string;
      createdAt: Date | string;
      supplier?: {
        id?: string | null;
        companyName?: string | null;
      } | null;
    }> | null;
  }>;
};

export type SupplierRateSourceType = "QUOTED" | "CONFIRMED" | "CATALOG";

export type SupplierRatesOrderSummary = {
  id: string;
  orderRef: string;
  enquiryId: string | null;
  orderNumber: string | null;
  status: string;
  createdAt: string;
  buyerName: string;
  itemCount: number;
  quotedSupplierCount: number;
  totalRateEntries: number;
};

export type SupplierColumnSummary = {
  supplierId: string;
  supplierName: string;
  quotedLinesCount: number;
  lowestLinesCount: number;
};

export type SupplierCellRate = {
  supplierId: string;
  supplierName: string;
  supplierUnitPrice: number;
  buyerUnitPrice: number | null;
  extraCharges: number;
  rateSource: SupplierRateSourceType;
  rateSourceLabel: string;
  rateStatus: string;
  isSelected: boolean;
  isLowest: boolean;
  leadTimeDays: number | null;
  quotedAt: string | null;
};

export type SupplierRateComparisonRow = {
  orderId: string;
  orderRef: string;
  orderDate: string;
  orderStatus: string;
  buyerName: string;
  lineItemId: string;
  productName: string;
  quantity: number;
  unit: string;
  ratesBySupplier: Record<string, SupplierCellRate>;
  lowestRate: number | null;
  highestRate: number | null;
  rateSpread: number | null;
  quotedCount: number;
  winningSupplier: string | null;
  winningRate: number | null;
  buyerRate: number | null;
};

export type SupplierRatesReportResult = {
  reportMode: RatesReportMode;
  orders: SupplierRatesOrderSummary[];
  suppliers: SupplierColumnSummary[];
  rows: SupplierRateComparisonRow[];
  selectedFields: SupplierRatesReportFieldKey[];
  summary: {
    totalOrdersCount: number;
    selectedOrdersCount: number;
    totalLineItemsCount: number;
    totalRateRowsCount: number;
    distinctSuppliersCount: number;
    distinctBuyersCount: number;
  };
};

/** Returns the primary rate value for a cell according to the active report mode. */
export function getCellComparisonRate(cell: Pick<SupplierCellRate, "supplierUnitPrice" | "buyerUnitPrice">, reportMode: RatesReportMode = "supplier"): number {
  if (reportMode === "buyer-delivered") {
    return cell.buyerUnitPrice ?? cell.supplierUnitPrice;
  }
  return cell.supplierUnitPrice;
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function toNumber(value: unknown, fallback = 0): number {
  if (value === null || value === undefined || value === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toIsoString(value: Date | string | null | undefined): string {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

function toTimestamp(value: Date | string | null | undefined): number {
  if (!value) return 0;
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Parses a comma-separated list of order IDs from query parameters.
 */
export function parseSelectedOrderIdsParam(raw?: string | null): string[] | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return [];
  return Array.from(
    new Set(
      trimmed
        .split(",")
        .map((id) => id.trim())
        .filter((id) => id.length > 0)
    )
  );
}

/**
 * Parses a comma-separated list of custom report field keys, keeping canonical
 * column ordering and falling back to defaults when absent or invalid.
 */
export function parseSelectedReportFieldsParam(
  raw?: string | null
): SupplierRatesReportFieldKey[] {
  if (raw === undefined || raw === null) {
    return [...DEFAULT_SUPPLIER_RATES_FIELDS];
  }
  const tokens = new Set(
    raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );
  const valid = SUPPLIER_RATES_REPORT_FIELDS
    .map((f) => f.key)
    .filter((key) => tokens.has(key));
  return valid.length > 0 ? valid : [...DEFAULT_SUPPLIER_RATES_FIELDS];
}

/**
 * Deterministic report-scoped anonymizer: maps each unique entity ID/name
 * consistently to `"Supplier 1"`, `"Supplier 2"`, ... or `"Buyer 1"`, `"Buyer 2"`, ...
 * when `enabled === true`, or returns the real name when `enabled === false`.
 */
export function createReportEntityLabelResolver(prefix: "Supplier" | "Buyer", enabled: boolean) {
  const indexMap = new Map<string, number>();

  return function resolveLabel(realName?: string | null, entityId?: string | null): string {
    const cleanName = (realName ?? "").trim();
    if (!enabled) {
      return cleanName || prefix;
    }

    const key = (entityId || cleanName).trim();
    if (!key) {
      return `${prefix} 1`;
    }

    if (!indexMap.has(key)) {
      indexMap.set(key, indexMap.size + 1);
    }

    return `${prefix} ${indexMap.get(key)}`;
  };
}

function dedupeLatestQuotesPerSupplier<
  T extends { id: string; supplierId: string; createdAt?: Date | string | null }
>(quotes: T[]): T[] {
  const sorted = quotes
    .map((quote, index) => ({ quote, index, ts: toTimestamp(quote.createdAt) }))
    .sort((a, b) => (b.ts !== a.ts ? b.ts - a.ts : a.index - b.index));

  const seen = new Set<string>();
  const latest: T[] = [];
  for (const { quote } of sorted) {
    if (seen.has(quote.supplierId)) continue;
    seen.add(quote.supplierId);
    latest.push(quote);
  }
  return latest;
}

const RATE_SOURCE_LABELS: Record<SupplierRateSourceType, string> = {
  QUOTED: "Quoted",
  CONFIRMED: "Order Rate",
  CATALOG: "Catalog Rate",
};

function formatDateDisplay(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  const raw = value === null || value === undefined ? "" : String(value);
  if (/[",\n\r]/.test(raw)) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
}

function compareSupplierColumnLabels(a: SupplierColumnSummary, b: SupplierColumnSummary, masked: boolean): number {
  if (masked) {
    const numA = Number(a.supplierName.replace(/\D+/g, "")) || 0;
    const numB = Number(b.supplierName.replace(/\D+/g, "")) || 0;
    if (numA !== numB) return numA - numB;
  }
  return a.supplierName.localeCompare(b.supplierName);
}

/**
 * Builds a side-by-side comparable product-wise supplier rates matrix across
 * selected orders, with deterministic masking and customizable fields.
 */
export function buildSupplierRatesReportData(
  sourceOrders: SupplierRatesOrderSource[],
  options: ReportMaskOptions = {}
): SupplierRatesReportResult {
  const reportMode: RatesReportMode = options.reportMode === "buyer-delivered" ? "buyer-delivered" : "supplier";
  const isBuyerDeliveredMode = reportMode === "buyer-delivered";
  const maskSupplier = Boolean(options.maskSupplier);
  const maskBuyer = Boolean(options.maskBuyer);
  const includeCandidateRates = isBuyerDeliveredMode ? false : Boolean(options.includeCandidateRates);
  const hasExplicitSelection = options.selectedOrderIds !== undefined && options.selectedOrderIds !== null;
  const selectedIdSet = hasExplicitSelection ? new Set(options.selectedOrderIds) : null;
  const defaultFields = isBuyerDeliveredMode
    ? DEFAULT_BUYER_DELIVERED_RATES_FIELDS
    : DEFAULT_SUPPLIER_RATES_FIELDS;
  const selectedFields =
    Array.isArray(options.fields) && options.fields.length > 0
      ? options.fields
      : [...defaultFields];

  const resolveBuyerName = createReportEntityLabelResolver("Buyer", maskBuyer);
  const resolveSupplierName = createReportEntityLabelResolver("Supplier", maskSupplier);

  const orders: SupplierRatesOrderSummary[] = [];
  const rows: SupplierRateComparisonRow[] = [];
  const supplierMap = new Map<string, SupplierColumnSummary>();
  const distinctBuyers = new Set<string>();
  let totalRateRowsCount = 0;

  for (const order of sourceOrders) {
    const orderRef = order.orderNumber || order.enquiryId || order.id;
    const orderDateIso = toIsoString(order.createdAt);
    const buyerRawName = order.user?.name || order.user?.email || "Builder";
    const buyerDisplayName = resolveBuyerName(buyerRawName, order.userId);
    const isOrderSelected = selectedIdSet === null || selectedIdSet.has(order.id);

    const quotedSupplierIdsForOrder = new Set<string>();
    let totalRateEntriesForOrder = 0;

    if (isOrderSelected) {
      distinctBuyers.add(order.userId || buyerDisplayName);
    }

    for (const item of order.items) {
      const productName = item.product?.name?.trim() || "Product";
      const unit = item.product?.unit?.trim() || "Unit";
      const quantity = toNumber(item.quantity, 0);

      const rawQuotes = item.supplierQuotes ?? [];
      const eligibleQuotes = isBuyerDeliveredMode
        ? rawQuotes.filter((q) => q.status === "SENT_TO_BUYER")
        : rawQuotes;
      const latestQuotes = dedupeLatestQuotesPerSupplier(eligibleQuotes);
      const seenSuppliersForItem = new Set<string>();
      const cellEntries: SupplierCellRate[] = [];

      for (const quote of latestQuotes) {
        quotedSupplierIdsForOrder.add(quote.supplierId);
        seenSuppliersForItem.add(quote.supplierId);

        const supplierUnitPrice = round2(toNumber(quote.unitPrice, 0));
        const buyerUnitPrice = toNullableNumber(quote.buyerUnitPrice);
        const extraCharges = round2(
          toNumber(quote.freightCharges, 0) +
            toNumber(quote.loadingCharges, 0) +
            toNumber(quote.unloadingCharges, 0) +
            toNumber(quote.otherCharges, 0)
        );
        const isSelected =
          order.selectedQuoteId === quote.id ||
          (order.selectedSupplierId === quote.supplierId &&
            (quote.status === "SENT_TO_BUYER" || quote.status === "ACCEPTED"));
        const supplierName = resolveSupplierName(quote.supplier?.companyName, quote.supplierId);
        totalRateEntriesForOrder += 1;

        if (isOrderSelected) {
          cellEntries.push({
            supplierId: quote.supplierId,
            supplierName,
            supplierUnitPrice,
            buyerUnitPrice: buyerUnitPrice !== null ? round2(buyerUnitPrice) : null,
            extraCharges,
            rateSource: "QUOTED",
            rateSourceLabel: RATE_SOURCE_LABELS.QUOTED,
            rateStatus: quote.status,
            isSelected,
            isLowest: false,
            leadTimeDays: quote.leadTimeDays ?? null,
            quotedAt: toIsoString(quote.createdAt) || null,
          });
        }
      }

      const allowConfirmedFallback = isBuyerDeliveredMode
        ? rawQuotes.length === 0 && Boolean(item.supplierId) && order.status !== "PLACED"
        : latestQuotes.length === 0 && Boolean(item.supplierId);

      if (allowConfirmedFallback && item.supplierId) {
        seenSuppliersForItem.add(item.supplierId);
        const supplierUnitPrice = round2(toNumber(item.supplierUnitPrice ?? item.unitPrice, 0));
        const buyerUnitPrice = round2(toNumber(item.unitPrice, 0));
        const supplierName = resolveSupplierName(item.supplier?.companyName, item.supplierId);
        totalRateEntriesForOrder += 1;

        if (isOrderSelected) {
          cellEntries.push({
            supplierId: item.supplierId,
            supplierName,
            supplierUnitPrice,
            buyerUnitPrice,
            extraCharges: 0,
            rateSource: "CONFIRMED",
            rateSourceLabel: RATE_SOURCE_LABELS.CONFIRMED,
            rateStatus: order.status,
            isSelected: order.selectedSupplierId === item.supplierId || order.status !== "PLACED",
            isLowest: false,
            leadTimeDays: null,
            quotedAt: null,
          });
        }
      }

      if (includeCandidateRates) {
        for (const candidate of item.candidates ?? []) {
          if (seenSuppliersForItem.has(candidate.supplierId)) continue;
          seenSuppliersForItem.add(candidate.supplierId);

          const supplierUnitPrice = round2(toNumber(candidate.unitPrice, 0));
          const supplierName = resolveSupplierName(candidate.supplier?.companyName, candidate.supplierId);
          totalRateEntriesForOrder += 1;

          if (isOrderSelected) {
            cellEntries.push({
              supplierId: candidate.supplierId,
              supplierName,
              supplierUnitPrice,
              buyerUnitPrice: null,
              extraCharges: 0,
              rateSource: "CATALOG",
              rateSourceLabel: RATE_SOURCE_LABELS.CATALOG,
              rateStatus: candidate.status || "PENDING",
              isSelected: false,
              isLowest: false,
              leadTimeDays: null,
              quotedAt: null,
            });
          }
        }
      }

      if (!isOrderSelected || cellEntries.length === 0) {
        continue;
      }

      const prices = cellEntries.map((c) => getCellComparisonRate(c, reportMode));
      const lowestRate = prices.length > 0 ? Math.min(...prices) : null;
      const highestRate = prices.length > 0 ? Math.max(...prices) : null;
      const rateSpread =
        lowestRate !== null && highestRate !== null ? round2(highestRate - lowestRate) : null;

      const ratesBySupplier: Record<string, SupplierCellRate> = {};
      let selectedEntry: SupplierCellRate | null = null;

      for (const entry of cellEntries) {
        const entryRate = getCellComparisonRate(entry, reportMode);
        const isLowest = lowestRate !== null && entryRate === lowestRate;
        const enriched: SupplierCellRate = { ...entry, isLowest };
        ratesBySupplier[entry.supplierId] = enriched;
        if (entry.isSelected && !selectedEntry) {
          selectedEntry = enriched;
        }

        const existingSup = supplierMap.get(entry.supplierId);
        if (existingSup) {
          existingSup.quotedLinesCount += 1;
          if (isLowest) existingSup.lowestLinesCount += 1;
        } else {
          supplierMap.set(entry.supplierId, {
            supplierId: entry.supplierId,
            supplierName: entry.supplierName,
            quotedLinesCount: 1,
            lowestLinesCount: isLowest ? 1 : 0,
          });
        }
      }

      totalRateRowsCount += cellEntries.length;

      rows.push({
        orderId: order.id,
        orderRef,
        orderDate: orderDateIso,
        orderStatus: order.status,
        buyerName: buyerDisplayName,
        lineItemId: item.id,
        productName,
        quantity,
        unit,
        ratesBySupplier,
        lowestRate,
        highestRate,
        rateSpread,
        quotedCount: cellEntries.length,
        winningSupplier: selectedEntry?.supplierName ?? null,
        winningRate: selectedEntry ? getCellComparisonRate(selectedEntry, reportMode) : null,
        buyerRate: round2(toNumber(item.unitPrice, 0)),
      });
    }

    orders.push({
      id: order.id,
      orderRef,
      enquiryId: order.enquiryId ?? null,
      orderNumber: order.orderNumber ?? null,
      status: order.status,
      createdAt: orderDateIso,
      buyerName: buyerDisplayName,
      itemCount: order.items.length,
      quotedSupplierCount: quotedSupplierIdsForOrder.size,
      totalRateEntries: totalRateEntriesForOrder,
    });
  }

  const suppliers = Array.from(supplierMap.values()).sort((a, b) =>
    compareSupplierColumnLabels(a, b, maskSupplier)
  );

  return {
    reportMode,
    orders,
    suppliers,
    rows,
    selectedFields,
    summary: {
      totalOrdersCount: orders.length,
      selectedOrdersCount: orders.filter((o) => selectedIdSet === null || selectedIdSet.has(o.id)).length,
      totalLineItemsCount: rows.length,
      totalRateRowsCount,
      distinctSuppliersCount: suppliers.length,
      distinctBuyersCount: distinctBuyers.size,
    },
  };
}

/**
 * Formats the comparable product-wise supplier rates matrix as UTF-8 BOM CSV
 * honoring the customized field selection.
 */
export function formatSupplierRatesCsv(
  report: SupplierRatesReportResult,
  fieldsOverride?: SupplierRatesReportFieldKey[]
): string {
  const fields =
    Array.isArray(fieldsOverride) && fieldsOverride.length > 0
      ? fieldsOverride
      : report.selectedFields;

  const headers: string[] = [];
  for (const field of fields) {
    if (field === "supplierColumns") {
      for (const sup of report.suppliers) {
        headers.push(`${sup.supplierName} Rate (INR)`);
      }
      continue;
    }
    const meta = SUPPLIER_RATES_REPORT_FIELDS.find((f) => f.key === field);
    if (field === "quantity") {
      headers.push("Quantity", "Unit");
    } else if (meta) {
      headers.push(meta.label);
    }
  }

  const lines = [headers.map(escapeCsvCell).join(",")];

  for (const row of report.rows) {
    const cells: Array<string | number | null | undefined> = [];
    for (const field of fields) {
      switch (field) {
        case "orderRef":
          cells.push(row.orderRef);
          break;
        case "orderDate":
          cells.push(formatDateDisplay(row.orderDate));
          break;
        case "orderStatus":
          cells.push(row.orderStatus);
          break;
        case "buyerName":
          cells.push(row.buyerName);
          break;
        case "productName":
          cells.push(row.productName);
          break;
        case "quantity":
          cells.push(row.quantity, row.unit);
          break;
        case "supplierColumns":
          for (const sup of report.suppliers) {
            const cell = row.ratesBySupplier[sup.supplierId];
            if (!cell) {
              cells.push("—");
            } else {
              const tags: string[] = [];
              if (cell.isLowest) tags.push("Lowest");
              if (cell.isSelected) tags.push("Selected");
              if (cell.rateSource === "CATALOG") tags.push("Catalog");
              const tagSuffix = tags.length > 0 ? ` (${tags.join(", ")})` : "";
              const displayedRate = getCellComparisonRate(cell, report.reportMode ?? "supplier");
              cells.push(`${displayedRate.toFixed(2)}${tagSuffix}`);
            }
          }
          break;
        case "lowestRate":
          cells.push(row.lowestRate !== null ? row.lowestRate.toFixed(2) : "");
          break;
        case "highestRate":
          cells.push(row.highestRate !== null ? row.highestRate.toFixed(2) : "");
          break;
        case "rateSpread":
          cells.push(row.rateSpread !== null ? row.rateSpread.toFixed(2) : "");
          break;
        case "quotedCount":
          cells.push(row.quotedCount);
          break;
        case "winningSupplier":
          cells.push(row.winningSupplier ?? "—");
          break;
        case "winningRate":
          cells.push(row.winningRate !== null ? row.winningRate.toFixed(2) : "");
          break;
        case "buyerRate":
          cells.push(row.buyerRate !== null ? row.buyerRate.toFixed(2) : "");
          break;
      }
    }
    lines.push(cells.map(escapeCsvCell).join(","));
  }

  return `\uFEFF${lines.join("\r\n")}\r\n`;
}
