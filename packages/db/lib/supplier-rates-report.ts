// Shared builder & CSV serializer for the Admin Product-Wise Supplier Rates Report.
//
// Framework-agnostic so both NestJS (apps/api) and Vitest unit tests can reuse
// identical grouping, quote-revision deduplication, buyer/supplier masking,
// and CSV formatting logic.

export type ReportMaskOptions = {
  maskSupplier?: boolean;
  maskBuyer?: boolean;
  includeCandidateRates?: boolean;
  selectedOrderIds?: string[] | null;
};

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

export type SupplierRateReportRow = {
  orderId: string;
  orderRef: string;
  orderDate: string;
  orderStatus: string;
  buyerName: string;
  lineItemId: string;
  productName: string;
  quantity: number;
  unit: string;
  supplierId: string;
  supplierName: string;
  rateSource: SupplierRateSourceType;
  rateSourceLabel: string;
  supplierUnitPrice: number;
  buyerUnitPrice: number | null;
  extraCharges: number;
  supplierLineTotal: number;
  rateStatus: string;
  isSelected: boolean;
  leadTimeDays: number | null;
  quotedAt: string | null;
};

export type SupplierRatesReportResult = {
  orders: SupplierRatesOrderSummary[];
  rows: SupplierRateReportRow[];
  summary: {
    totalOrdersCount: number;
    selectedOrdersCount: number;
    totalLineItemsCount: number;
    totalRateRowsCount: number;
    distinctSuppliersCount: number;
    distinctBuyersCount: number;
  };
};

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
  QUOTED: "Quoted Rate",
  CONFIRMED: "Order Rate",
  CATALOG: "Initial Catalog Rate",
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

/**
 * Builds the product-wise supplier rates report across orders placed, supporting
 * selectable order IDs and independent buyer/supplier masking.
 */
export function buildSupplierRatesReportData(
  sourceOrders: SupplierRatesOrderSource[],
  options: ReportMaskOptions = {}
): SupplierRatesReportResult {
  const maskSupplier = Boolean(options.maskSupplier);
  const maskBuyer = Boolean(options.maskBuyer);
  const includeCandidateRates = Boolean(options.includeCandidateRates);
  const hasExplicitSelection = options.selectedOrderIds !== undefined && options.selectedOrderIds !== null;
  const selectedIdSet = hasExplicitSelection ? new Set(options.selectedOrderIds) : null;

  const resolveBuyerName = createReportEntityLabelResolver("Buyer", maskBuyer);
  const resolveSupplierName = createReportEntityLabelResolver("Supplier", maskSupplier);

  const orders: SupplierRatesOrderSummary[] = [];
  const rows: SupplierRateReportRow[] = [];

  const distinctSuppliers = new Set<string>();
  const distinctBuyers = new Set<string>();
  let totalLineItemsCount = 0;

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

      const latestQuotes = dedupeLatestQuotesPerSupplier(item.supplierQuotes ?? []);
      const quotedSupplierIdsForItem = new Set<string>();
      const itemRows: SupplierRateReportRow[] = [];

      for (const quote of latestQuotes) {
        quotedSupplierIdsForOrder.add(quote.supplierId);
        quotedSupplierIdsForItem.add(quote.supplierId);

        const supplierUnitPrice = round2(toNumber(quote.unitPrice, 0));
        const buyerUnitPrice = toNullableNumber(quote.buyerUnitPrice);
        const extraCharges = round2(
          toNumber(quote.freightCharges, 0) +
            toNumber(quote.loadingCharges, 0) +
            toNumber(quote.unloadingCharges, 0) +
            toNumber(quote.otherCharges, 0)
        );
        const supplierLineTotal = round2(supplierUnitPrice * quantity);

        const isSelected =
          order.selectedQuoteId === quote.id ||
          (order.selectedSupplierId === quote.supplierId &&
            (quote.status === "SENT_TO_BUYER" || quote.status === "ACCEPTED"));

        const supplierName = resolveSupplierName(quote.supplier?.companyName, quote.supplierId);
        totalRateEntriesForOrder += 1;

        if (isOrderSelected) {
          distinctSuppliers.add(quote.supplierId);
          itemRows.push({
            orderId: order.id,
            orderRef,
            orderDate: orderDateIso,
            orderStatus: order.status,
            buyerName: buyerDisplayName,
            lineItemId: item.id,
            productName,
            quantity,
            unit,
            supplierId: quote.supplierId,
            supplierName,
            rateSource: "QUOTED",
            rateSourceLabel: RATE_SOURCE_LABELS.QUOTED,
            supplierUnitPrice,
            buyerUnitPrice: buyerUnitPrice !== null ? round2(buyerUnitPrice) : null,
            extraCharges,
            supplierLineTotal,
            rateStatus: quote.status,
            isSelected,
            leadTimeDays: quote.leadTimeDays ?? null,
            quotedAt: toIsoString(quote.createdAt) || null,
          });
        }
      }

      // If no SupplierQuote was submitted for this OrderItem, include the
      // assigned supplier's order rate so confirmed/placed orders still appear.
      if (latestQuotes.length === 0 && item.supplierId) {
        quotedSupplierIdsForItem.add(item.supplierId);
        const supplierUnitPrice = round2(
          toNumber(item.supplierUnitPrice ?? item.unitPrice, 0)
        );
        const buyerUnitPrice = round2(toNumber(item.unitPrice, 0));
        const supplierLineTotal = round2(supplierUnitPrice * quantity);
        const supplierName = resolveSupplierName(item.supplier?.companyName, item.supplierId);
        totalRateEntriesForOrder += 1;

        if (isOrderSelected) {
          distinctSuppliers.add(item.supplierId);
          itemRows.push({
            orderId: order.id,
            orderRef,
            orderDate: orderDateIso,
            orderStatus: order.status,
            buyerName: buyerDisplayName,
            lineItemId: item.id,
            productName,
            quantity,
            unit,
            supplierId: item.supplierId,
            supplierName,
            rateSource: "CONFIRMED",
            rateSourceLabel: RATE_SOURCE_LABELS.CONFIRMED,
            supplierUnitPrice,
            buyerUnitPrice,
            extraCharges: 0,
            supplierLineTotal,
            rateStatus: order.status,
            isSelected: order.selectedSupplierId === item.supplierId || order.status !== "PLACED",
            leadTimeDays: null,
            quotedAt: null,
          });
        }
      }

      if (includeCandidateRates) {
        for (const candidate of item.candidates ?? []) {
          if (quotedSupplierIdsForItem.has(candidate.supplierId)) continue;
          quotedSupplierIdsForItem.add(candidate.supplierId);

          const supplierUnitPrice = round2(toNumber(candidate.unitPrice, 0));
          const supplierLineTotal = round2(supplierUnitPrice * quantity);
          const supplierName = resolveSupplierName(candidate.supplier?.companyName, candidate.supplierId);
          totalRateEntriesForOrder += 1;

          if (isOrderSelected) {
            distinctSuppliers.add(candidate.supplierId);
            itemRows.push({
              orderId: order.id,
              orderRef,
              orderDate: orderDateIso,
              orderStatus: order.status,
              buyerName: buyerDisplayName,
              lineItemId: item.id,
              productName,
              quantity,
              unit,
              supplierId: candidate.supplierId,
              supplierName,
              rateSource: "CATALOG",
              rateSourceLabel: RATE_SOURCE_LABELS.CATALOG,
              supplierUnitPrice,
              buyerUnitPrice: null,
              extraCharges: 0,
              supplierLineTotal,
              rateStatus: candidate.status || "PENDING",
              isSelected: false,
              leadTimeDays: null,
              quotedAt: null,
            });
          }
        }
      }

      if (isOrderSelected) {
        if (itemRows.length > 0) {
          totalLineItemsCount += 1;
        }
        // Sort product rates lowest supplier rate first, prioritizing QUOTED > CONFIRMED > CATALOG
        const sourcePriority: Record<SupplierRateSourceType, number> = {
          QUOTED: 0,
          CONFIRMED: 1,
          CATALOG: 2,
        };
        itemRows.sort((a, b) => {
          if (sourcePriority[a.rateSource] !== sourcePriority[b.rateSource]) {
            return sourcePriority[a.rateSource] - sourcePriority[b.rateSource];
          }
          if (a.supplierUnitPrice !== b.supplierUnitPrice) {
            return a.supplierUnitPrice - b.supplierUnitPrice;
          }
          return a.supplierName.localeCompare(b.supplierName);
        });
        rows.push(...itemRows);
      }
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

  return {
    orders,
    rows,
    summary: {
      totalOrdersCount: orders.length,
      selectedOrdersCount: orders.filter((o) => selectedIdSet === null || selectedIdSet.has(o.id)).length,
      totalLineItemsCount,
      totalRateRowsCount: rows.length,
      distinctSuppliersCount: distinctSuppliers.size,
      distinctBuyersCount: distinctBuyers.size,
    },
  };
}

/**
 * Formats the product-wise supplier rates report as UTF-8 BOM CSV.
 */
export function formatSupplierRatesCsv(rows: SupplierRateReportRow[]): string {
  const headers = [
    "Order Ref",
    "Order Date",
    "Order Status",
    "Buyer Name",
    "Product Name",
    "Quantity",
    "Unit",
    "Supplier Name",
    "Rate Source",
    "Supplier Rate (INR)",
    "Buyer Rate (INR)",
    "Extra Charges (INR)",
    "Supplier Line Value (INR)",
    "Rate Status",
    "Selected",
    "Lead Time (Days)",
    "Quoted At",
  ];

  const lines = [headers.map(escapeCsvCell).join(",")];

  for (const row of rows) {
    lines.push(
      [
        row.orderRef,
        formatDateDisplay(row.orderDate),
        row.orderStatus,
        row.buyerName,
        row.productName,
        row.quantity,
        row.unit,
        row.supplierName,
        row.rateSourceLabel,
        row.supplierUnitPrice.toFixed(2),
        row.buyerUnitPrice !== null ? row.buyerUnitPrice.toFixed(2) : "",
        row.extraCharges.toFixed(2),
        row.supplierLineTotal.toFixed(2),
        row.rateStatus,
        row.isSelected ? "Yes" : "No",
        row.leadTimeDays ?? "",
        row.quotedAt ? formatDateDisplay(row.quotedAt) : "",
      ]
        .map(escapeCsvCell)
        .join(",")
    );
  }

  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

