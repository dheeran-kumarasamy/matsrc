import {
  prisma,
  notifyCustomerOrderStatusChanged,
  notifyPaymentRequired,
  calculateLineGst,
  calculateQuoteChargesGst,
  formatDispatchDateIn,
  parseOptionalDispatchDate,
  parseOptionalQuoteCharge,
  parseQuotedPrice,
  roundCurrency,
  sortLineItemsByCartOrder,
  lockAdvanceAccountRow,
  releaseAdvanceReservation,
  generateOrderNumber,
  resolveMarkupForProduct,
  resolveEffectiveMarkupPercent,
  calculateMarkup,
  isValidSupplierPrice,
  resolveOrderConfirmationSnapshot,
  assertFullOrderSnapshotIntegrity,
  ConcurrentConfirmationLostError,
  checkOrderDispatchEligibility,
  GENERIC_ORDER_CLOSURE_REASON,
  closeCompetingSuppliersForOrder,
  sanitizeOrderTrackingNote,
  resolveSitePincode,
  getConsolidatedSupplierRating,
  syncSupplierListingPriceFromQuote,
  ISSUED_PO_STATUSES,
  assertSupplierApproved,
  assertSupplierCanTransitionOrder,
  isSupplierApproved,
  shouldDeactivateProductsForKycStatus,
  type ConsolidatedSupplierRating,
  type SyncSupplierListingPriceResult,
} from "@matsrc/db";
import { formatCurrency, formatProductPrice } from "./currency";
import { waitUntil } from "@vercel/functions";
import { parsePhoneNumber } from "libphonenumber-js";
import { getProductImage } from "./category-images";
import {
  groupByCanonicalProduct,
  resolveHeadlinePrice,
  resolveLowestPriceForQuantity,
  resolvePriceRange,
  resolveMinimumDisplayPrice,
  type ResolutionCandidate,
} from "./resolution";
import { sendWhatsAppMessage } from "./twilio-whatsapp";
import { isValidOrderStatusTransition } from "./order-status-transitions";
import { getBackendApiUrl, getSupplierServiceHeaders } from "./service-auth";
import { resolveSupplierOrderReference } from "./order-display";
import { getBuyerDisplayName } from "./buyer-display";
import {
  buildMarketScrollItems,
  type CategoryMarketMetric,
  type MarketScrollItem,
} from "./market-scroller";

export type { MarketScrollItem };





type OrderStatus = "PLACED" | "PROCESSING" | "DISPATCHED" | "OUT_FOR_DELIVERY" | "DELIVERED" | "CANCELLED";

type SupplierContext = {
  user: {
    id: string;
    name: string | null;
    email: string | null;
    phone: string | null;
    whatsappNumber: string | null;
    kycStatus: "PENDING" | "APPROVED" | "REJECTED";
    supplierProfile: { id: string; companyName: string; bisLicenceNo: string | null; region: string | null } | null;
  };
  supplierProfile: { id: string; companyName: string; bisLicenceNo: string | null; region: string | null };
};

export type KycDocType = "GST_CERT" | "TRADE_LICENCE" | "BIS_CERT" | "AADHAAR";
export type KycDocStatus = {
  type: KycDocType;
  label: string;
  required: boolean;
  verified: boolean;
  fileUrl: string | null;
  submittedAt: string | null;
};

export type PricingTierInput = {
  minQty: string;
  maxQty: string;
  price: string;
};

type ListingInput = {
  title: string;
  category: string;
  grade: string;
  // Physical size/diameter spec (e.g. "8mm", "16mm") — optional. Feeds the
  // cross-supplier CanonicalProduct grouping key (see
  // resolveCanonicalAssignment() below) so listings that only differ by
  // size are never collapsed into a single buyer-facing PLP card.
  sizeLabel?: string;
  unit: string;
  maxServiceableQty: string;
  price: string;
  brand?: string;
  description?: string;
  pricingTiers?: PricingTierInput[];
  images?: string[];
};

function slugify(value: string) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50);
}

export { formatCurrency, formatProductPrice };

function formatDate(value: Date | null | undefined) {
  if (!value) return "TBD";
  return new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short" }).format(value);
}

function humanizeToken(value: string) {
  return value.replace(/_/g, " ");
}

function mapOrderStatus(status: OrderStatus): "NEW" | "PACKING" | "IN_TRANSIT" {
  if (status === "DISPATCHED" || status === "OUT_FOR_DELIVERY") return "IN_TRANSIT";
  if (status === "PROCESSING") return "PACKING";
  return "NEW";
}

function isPoolTimeoutError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("Timed out fetching a new connection from the connection pool");
}

function isMissingPricingSchemaError(error: unknown) {
  if (!error || typeof error !== "object") return false;

  const maybeError = error as {
    code?: string;
    meta?: { column?: string; table?: string };
    message?: string;
  };

  if (
    maybeError.code === "P2022" &&
    (maybeError.meta?.column?.includes("maxServiceableQty") ||
      maybeError.meta?.column?.includes("isOrderable") ||
      maybeError.meta?.column?.includes("Product.isOrderable") ||
      maybeError.meta?.column?.includes("Category.isOrderable"))
  ) {
    return true;
  }

  if (
    maybeError.code === "P2021" &&
    (maybeError.meta?.table?.includes("PricingTier") ||
      maybeError.meta?.table?.includes("OrderSplittingConfig"))
  ) {
    return true;
  }

  const message = maybeError.message ?? "";
  return (
    message.includes("maxServiceableQty") ||
    message.includes("PricingTier") ||
    message.includes("isOrderable") ||
    message.includes("OrderSplittingConfig")
  );
}

/**
 * Schema changes are managed strictly via Prisma migrations (`packages/db/prisma/migrations`).
 * Runtime requests never execute DDL.
 */
export async function ensurePricingSchema(): Promise<void> {}

async function sleep(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function withPoolTimeoutRetry<T>(operation: () => Promise<T>): Promise<T> {
  const maxAttempts = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (!isPoolTimeoutError(error) || attempt === maxAttempts) {
        throw error;
      }

      await sleep(150 * attempt);
    }
  }

  throw new Error("Unexpected retry state while acquiring database connection");
}

export class SupplierUserNotFoundError extends Error {
  readonly statusCode = 401;

  constructor(email?: string) {
    super("Supplier user account not found for active session");
    this.name = "SupplierUserNotFoundError";
    void email;
  }
}

export async function ensureSupplierContext(email: string): Promise<SupplierContext> {
  await ensurePricingSchema();
  let user: {
    id: string;
    name: string | null;
    email: string | null;
    phone: string | null;
    whatsappNumber: string | null;
    kycStatus: "PENDING" | "APPROVED" | "REJECTED";
    supplierProfile: { id: string; companyName: string; bisLicenceNo: string | null; region: string | null } | null;
  };
  try {
    user = await withPoolTimeoutRetry<{
      id: string;
      name: string | null;
      email: string | null;
      phone: string | null;
      whatsappNumber: string | null;
      kycStatus: "PENDING" | "APPROVED" | "REJECTED";
      supplierProfile: { id: string; companyName: string; bisLicenceNo: string | null; region: string | null } | null;
    }>(() =>
      prisma.user.findUniqueOrThrow({
        where: { email },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          whatsappNumber: true,
          kycStatus: true,
          supplierProfile: {
            select: { id: true, companyName: true, bisLicenceNo: true, region: true },
          },
        },
      }),
    );
  } catch (error: any) {
    if (error?.code === "P2025") {
      throw new SupplierUserNotFoundError(email);
    }
    throw error;
  }

  if (!user.supplierProfile) {
    const profile = await withPoolTimeoutRetry(() =>
      prisma.supplierProfile.create({
        data: {
          userId: user.id,
          companyName: user.name ?? "Buildohub.in Demo Supplies",
        },
      }),
    );

    return { user, supplierProfile: profile as SupplierContext["supplierProfile"] };
  }

  return { user, supplierProfile: user.supplierProfile };
}

export async function getMarketScrollerData(email: string): Promise<MarketScrollItem[]> {
  const { supplierProfile } = await ensureSupplierContext(email);

  const supplierCategories = await withPoolTimeoutRetry(() =>
    prisma.category.findMany({
      where: {
        products: {
          some: { supplierId: supplierProfile.id, isActive: true },
        },
      },
      select: { id: true, name: true },
    }),
  );

  if (supplierCategories.length === 0) return [];

  const categoryIds = supplierCategories.map((category) => category.id);
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

  type AggRow = {
    categoryId: string;
    total30dQty: number | null;
    total30dValue: number | null;
    my30dQty: number | null;
    my30dValue: number | null;
    totalAllQty: number | null;
    totalAllValue: number | null;
    myAllQty: number | null;
    myAllValue: number | null;
  };

  const [rows, openRfqItems, pendingDispatchItems, deliveredItems] = await withPoolTimeoutRetry(() =>
    Promise.all([
      prisma.$queryRaw<AggRow[]>`
        SELECT
          p."categoryId" AS "categoryId",
          COALESCE(SUM(CASE WHEN o."createdAt" >= ${thirtyDaysAgo} THEN oi.quantity ELSE 0 END), 0)::double precision AS "total30dQty",
          COALESCE(SUM(CASE WHEN o."createdAt" >= ${thirtyDaysAgo} THEN oi.quantity * COALESCE(oi."supplierUnitPrice", oi."unitPrice") ELSE 0 END), 0)::double precision AS "total30dValue",
          COALESCE(SUM(CASE WHEN o."createdAt" >= ${thirtyDaysAgo} AND oi."supplierId" = ${supplierProfile.id} THEN oi.quantity ELSE 0 END), 0)::double precision AS "my30dQty",
          COALESCE(SUM(CASE WHEN o."createdAt" >= ${thirtyDaysAgo} AND oi."supplierId" = ${supplierProfile.id} THEN oi.quantity * COALESCE(oi."supplierUnitPrice", oi."unitPrice") ELSE 0 END), 0)::double precision AS "my30dValue",
          COALESCE(SUM(oi.quantity), 0)::double precision AS "totalAllQty",
          COALESCE(SUM(oi.quantity * COALESCE(oi."supplierUnitPrice", oi."unitPrice")), 0)::double precision AS "totalAllValue",
          COALESCE(SUM(CASE WHEN oi."supplierId" = ${supplierProfile.id} THEN oi.quantity ELSE 0 END), 0)::double precision AS "myAllQty",
          COALESCE(SUM(CASE WHEN oi."supplierId" = ${supplierProfile.id} THEN oi.quantity * COALESCE(oi."supplierUnitPrice", oi."unitPrice") ELSE 0 END), 0)::double precision AS "myAllValue"
        FROM "OrderItem" oi
        JOIN "Order" o ON oi."orderId" = o.id
        JOIN "Product" p ON oi."productId" = p.id
        WHERE p."categoryId" = ANY(${categoryIds}::text[])
          AND o.status::text != 'CANCELLED'
        GROUP BY p."categoryId"
      `,
      prisma.orderItem.findMany({
        where: {
          order: { status: "PLACED", selectedSupplierId: null },
          OR: [
            { supplierId: supplierProfile.id },
            { candidates: { some: { supplierId: supplierProfile.id, status: "PENDING" } } },
          ],
        },
        select: {
          orderId: true,
          quantity: true,
          unitPrice: true,
          supplierUnitPrice: true,
          candidates: {
            where: { supplierId: supplierProfile.id, status: "PENDING" },
            select: { unitPrice: true },
            take: 1,
          },
        },
      }),
      prisma.orderItem.findMany({
        where: {
          supplierId: supplierProfile.id,
          order: {
            status: "PROCESSING",
            OR: [{ selectedSupplierId: null }, { selectedSupplierId: supplierProfile.id }],
          },
        },
        select: {
          orderId: true,
          quantity: true,
          unitPrice: true,
          supplierUnitPrice: true,
        },
      }),
      prisma.orderItem.findMany({
        where: {
          supplierId: supplierProfile.id,
          order: { status: "DELIVERED" },
        },
        select: {
          orderId: true,
          quantity: true,
          unitPrice: true,
          supplierUnitPrice: true,
        },
      }),
    ]),
  );

  const rowMap = new Map(rows.map((row) => [row.categoryId, row]));
  const categoryMetrics: CategoryMarketMetric[] = supplierCategories.map((category) => {
    const row = rowMap.get(category.id);
    return {
      categoryId: category.id,
      category: category.name,
      total30dQty: Number(row?.total30dQty ?? 0),
      total30dValue: Number(row?.total30dValue ?? 0),
      my30dQty: Number(row?.my30dQty ?? 0),
      my30dValue: Number(row?.my30dValue ?? 0),
      totalAllQty: Number(row?.totalAllQty ?? 0),
      totalAllValue: Number(row?.totalAllValue ?? 0),
      myAllQty: Number(row?.myAllQty ?? 0),
      myAllValue: Number(row?.myAllValue ?? 0),
    };
  });

  const openRfqOrderIds = new Set<string>();
  let openRfqValue = 0;
  for (const item of openRfqItems) {
    openRfqOrderIds.add(item.orderId);
    const price = item.candidates[0]?.unitPrice ?? item.supplierUnitPrice ?? item.unitPrice;
    openRfqValue += Number(price) * item.quantity;
  }

  const pendingDispatchOrderIds = new Set<string>();
  let pendingDispatchValue = 0;
  for (const item of pendingDispatchItems) {
    pendingDispatchOrderIds.add(item.orderId);
    const price = item.supplierUnitPrice ?? item.unitPrice;
    pendingDispatchValue += Number(price) * item.quantity;
  }

  const deliveredOrderIds = new Set<string>();
  let deliveredOrderValue = 0;
  for (const item of deliveredItems) {
    deliveredOrderIds.add(item.orderId);
    const price = item.supplierUnitPrice ?? item.unitPrice;
    deliveredOrderValue += Number(price) * item.quantity;
  }

  return buildMarketScrollItems(categoryMetrics, {
    openRfqCount: openRfqOrderIds.size,
    openRfqValue,
    pendingDispatchCount: pendingDispatchOrderIds.size,
    pendingDispatchValue,
    deliveredOrderCount: deliveredOrderIds.size,
    deliveredOrderValue,
  });
}

// ─────────────────────────────────────────────
// District-Wise Price Intelligence (Phase 5) — surfaces the Apify-scraped
// serving layer (PricingDistrictPriceDaily / PricingTrendMonthly) to
// suppliers, scoped to materials matching their own active listing
// categories. Matched either directly (PricingCanonicalSku.matsrcListingId
// pointing at one of the supplier's own product ids) or, when no direct
// match exists, by case-insensitive material-category-name match against
// the supplier's active listing categories — so the widget is never empty
// just because the direct-listing link hasn't been set up yet. Read-only;
// only rows explicitly marked publicDisplayAllowed are ever surfaced (same
// gating rule as the NestJS PublicPricingController / builder report).
// ─────────────────────────────────────────────

export type SupplierDistrictPriceTrendPoint = {
  monthStart: string;
  medianPerBaseUnit: number;
  momChangePct: number | null;
};

export type SupplierDistrictPriceRow = {
  canonicalSkuCode: string;
  materialName: string;
  districtCode: string;
  districtName: string;
  baseUnit: string;
  latestPriceDate: string;
  medianPerBaseUnit: number;
  minPerBaseUnit: number | null;
  maxPerBaseUnit: number | null;
  confidence: "HIGH" | "MEDIUM" | "LOW";
  matsrcMedianPerBaseUnit: number | null;
  trend: SupplierDistrictPriceTrendPoint[];
};

export async function getSupplierDistrictPricing(email: string): Promise<SupplierDistrictPriceRow[]> {
  const { supplierProfile } = await ensureSupplierContext(email);

  const myProducts = await prisma.product.findMany({
    where: { supplierId: supplierProfile.id, isActive: true },
    select: { id: true, category: { select: { name: true } } },
  });
  if (myProducts.length === 0) return [];

  const myProductIds = myProducts.map((p) => p.id);
  const myCategoryNames = Array.from(
    new Set(myProducts.map((p) => p.category?.name).filter((n): n is string => Boolean(n)))
  );

  let canonicalSkus = await prisma.pricingCanonicalSku.findMany({
    where: { matsrcListingId: { in: myProductIds } },
    select: { id: true, code: true, materialCategory: { select: { name: true } } },
  });

  if (canonicalSkus.length === 0 && myCategoryNames.length > 0) {
    canonicalSkus = await prisma.pricingCanonicalSku.findMany({
      where: {
        isActive: true,
        materialCategory: { name: { in: myCategoryNames, mode: "insensitive" } },
      },
      select: { id: true, code: true, materialCategory: { select: { name: true } } },
      take: 50,
    });
  }

  if (canonicalSkus.length === 0) return [];

  const canonicalSkuIds = canonicalSkus.map((s) => s.id);
  const skuById = new Map(canonicalSkus.map((s) => [s.id, s]));

  // Phase 6F: this Supplier District Pricing view is explicitly
  // district-scoped (spec §28 — supplier UI must never present a
  // state-level reference as this supplier's district market price unless
  // the supplier itself provides district applicability). Only DISTRICT-
  // level rows participate here.
  const latestDaily = await prisma.pricingDistrictPriceDaily.findMany({
    where: { canonicalSkuId: { in: canonicalSkuIds }, geographyLevel: "DISTRICT", publicDisplayAllowed: true },
    orderBy: { priceDate: "desc" },
    take: 300,
    include: { district: { select: { id: true, code: true, name: true } } },
  });

  const latestByKey = new Map<string, (typeof latestDaily)[number]>();
  for (const row of latestDaily) {
    if (!row.districtId) continue;
    const key = `${row.canonicalSkuId}:${row.districtId}`;
    if (!latestByKey.has(key)) latestByKey.set(key, row);
  }

  const rows: SupplierDistrictPriceRow[] = [];
  for (const row of latestByKey.values()) {
    if (!row.districtId || !row.district) continue;
    const sku = skuById.get(row.canonicalSkuId);
    if (!sku) continue;

    const trendRows = await prisma.pricingTrendMonthly.findMany({
      where: { canonicalSkuId: row.canonicalSkuId, geographyLevel: "DISTRICT", districtId: row.districtId },
      orderBy: { monthStart: "desc" },
      take: 6,
    });

    rows.push({
      canonicalSkuCode: sku.code,
      materialName: sku.materialCategory?.name ?? sku.code,
      districtCode: row.district.code,
      districtName: row.district.name,
      baseUnit: row.baseUnit,
      latestPriceDate: row.priceDate.toISOString().slice(0, 10),
      medianPerBaseUnit: Number(row.medianPerBaseUnit),
      minPerBaseUnit: row.minPerBaseUnit !== null ? Number(row.minPerBaseUnit) : null,
      maxPerBaseUnit: row.maxPerBaseUnit !== null ? Number(row.maxPerBaseUnit) : null,
      confidence: row.confidence,
      matsrcMedianPerBaseUnit:
        row.matsrcMedianPerBaseUnit !== null ? Number(row.matsrcMedianPerBaseUnit) : null,
      trend: trendRows.map((t) => ({
        monthStart: t.monthStart.toISOString().slice(0, 10),
        medianPerBaseUnit: Number(t.medianPerBaseUnit),
        momChangePct: t.momChangePct !== null ? Number(t.momChangePct) : null,
      })),
    });
  }

  rows.sort((a, b) => a.materialName.localeCompare(b.materialName) || a.districtName.localeCompare(b.districtName));

  return rows;
}

export async function getSupplierDashboardData(email: string) {

  const { supplierProfile } = await ensureSupplierContext(email);

  const [activeListings, confirmedIncomingOrders, pendingEnquiries, servedOrders, servedOrderItems] = await Promise.all([
    prisma.product.count({ where: { supplierId: supplierProfile.id, isActive: true } }),
    prisma.orderItem.findMany({
      where: {
        supplierId: supplierProfile.id,
        order: {
          status: {
            in: ["PROCESSING", "DISPATCHED", "OUT_FOR_DELIVERY"],
          },
          OR: [
            { selectedSupplierId: null },
            { selectedSupplierId: supplierProfile.id },
          ],
        },
      },
      include: { product: { include: { brandRef: true } }, order: true },
      orderBy: { order: { createdAt: "desc" } },
      take: 5,
    }),
    prisma.orderItem.findMany({
      where: {
        order: {
          status: "PLACED",
          selectedSupplierId: null,
        },
        OR: [
          { supplierId: supplierProfile.id },
          { candidates: { some: { supplierId: supplierProfile.id, status: "PENDING" } } },
        ],
      },
      include: { product: { include: { brandRef: true } }, order: true },
      orderBy: { order: { createdAt: "desc" } },
      take: 20,
    }),
    prisma.order.count({ where: { status: "DELIVERED", items: { some: { supplierId: supplierProfile.id } } } }),
    prisma.orderItem.findMany({
      where: { supplierId: supplierProfile.id, order: { status: "DELIVERED" } },
      select: { quantity: true, unitPrice: true },
    }),
  ]);

  const servedOrderValue = servedOrderItems.reduce((total, item) => total + Number(item.unitPrice) * item.quantity, 0);

  // Group incoming orders by orderId so multi-item orders are consolidated
  const incomingOrderGroups = new Map<string, { order: any; items: any[] }>();
  for (const item of confirmedIncomingOrders) {
    let group = incomingOrderGroups.get(item.orderId);
    if (!group) {
      group = { order: item.order, items: [] };
      incomingOrderGroups.set(item.orderId, group);
    }
    group.items.push(item);
  }

  // Group pending enquiries by orderId
  const pendingEnquiryGroups = new Map<string, { order: any; items: any[] }>();
  for (const item of pendingEnquiries) {
    let group = pendingEnquiryGroups.get(item.orderId);
    if (!group) {
      group = { order: item.order, items: [] };
      pendingEnquiryGroups.set(item.orderId, group);
    }
    group.items.push(item);
  }

  return {
    kpis: [
      { label: "Active Listings", value: String(activeListings), hint: "Live SKUs visible to builders" },
      {
        label: "Incoming Orders",
        value: String(incomingOrderGroups.size),
        hint: "Confirmed orders after customer confirmation",
      },
      {
        label: "Pending Enquiries",
        value: String(pendingEnquiryGroups.size),
        hint: "Submitted enquiries awaiting your decision",
      },
      { label: "Fulfilment Rate", value: String(servedOrders), hint: `${formatCurrency(servedOrderValue)} value served` },
    ],
    orders: Array.from(incomingOrderGroups.entries()).slice(0, 5).map(([orderId, { order, items }]) => {
      const firstItem = items[0];
      const extraCount = items.length - 1;
      return {
        id: orderId,
        // S15: canonical supplier-facing Order reference — see
        // apps/supplier/lib/order-display.ts. Never the raw `id` above.
        displayOrderNumber: resolveSupplierOrderReference(order),
        material: extraCount > 0 ? `${firstItem.product.name} (+${extraCount} more)` : firstItem.product.name,
        // S06: see getSupplierOrders's brand resolution comment — FK-first,
        // free-text-fallback, null when the product genuinely has no brand.
        brand: firstItem.product.brandRef?.name ?? firstItem.product.brand ?? null,
        quantity: extraCount > 0 ? `${items.length} items` : `${firstItem.quantity} ${firstItem.product.unit}`,
        eta: formatDate(firstItem.deliveryDate ?? order.deliveryDate),
        status: mapOrderStatus(order.status),
      };
    }),
    pendingEnquiries: Array.from(pendingEnquiryGroups.entries()).slice(0, 5).map(([orderId, { order, items }]) => {
      const firstItem = items[0];
      const extraCount = items.length - 1;
      return {
        id: orderId,
        displayOrderNumber: resolveSupplierOrderReference(order),
        material: extraCount > 0 ? `${firstItem.product.name} (+${extraCount} more)` : firstItem.product.name,
        brand: firstItem.product.brandRef?.name ?? firstItem.product.brand ?? null,
        quantity: extraCount > 0 ? `${items.length} items` : `${firstItem.quantity} ${firstItem.product.unit}`,
        eta: formatDate(firstItem.deliveryDate ?? order.deliveryDate),
      };
    }),
  };
}

export async function getSupplierListings(email: string): Promise<SupplierListingRow[]> {
  const { supplierProfile } = await ensureSupplierContext(email);

  let listings: any[] = [];
  try {
    listings = await prisma.product.findMany({
      where: { supplierId: supplierProfile.id },
      select: {
        id: true,
        name: true,
        description: true,
        category: { select: { name: true } },
        grade: true,
        unit: true,
        basePrice: true,
        stock: true,
        maxServiceableQty: true,
        isActive: true,
      },
      orderBy: { updatedAt: "desc" },
    });
  } catch (error) {
    if (!isMissingPricingSchemaError(error)) throw error;
    await ensurePricingSchema();
    try {
      listings = await prisma.product.findMany({
        where: { supplierId: supplierProfile.id },
        select: {
          id: true,
          name: true,
          description: true,
          category: { select: { name: true } },
          grade: true,
          unit: true,
          basePrice: true,
          stock: true,
          maxServiceableQty: true,
          isActive: true,
        },
        orderBy: { updatedAt: "desc" },
      });
    } catch {
      listings = await prisma.product.findMany({
        where: { supplierId: supplierProfile.id },
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          name: true,
          description: true,
          category: { select: { name: true } },
          grade: true,
          unit: true,
          basePrice: true,
          stock: true,
          isActive: true,
        },
      });
    }
  }

  return listings.map((product: any) => ({
    id: product.id,
    name: product.name,
    description: product.description ?? null,
    category: product.category.name,
    grade: product.grade ?? "NA",
    unit: product.unit,
    price: `${formatProductPrice(product.basePrice.toString())} / ${product.unit}`,
    stock: `${product.stock} ${product.unit}`,
    maxServiceableQty: `${product.maxServiceableQty ?? product.stock} ${product.unit}`,
    active: product.isActive,
  }));
}

export async function getPublicSupplierListings(options?: { fullImages?: boolean }) {
  await ensurePricingSchema();
  let listings: any[] = [];
  const approvedSupplierWhere = { supplier: { user: { kycStatus: "APPROVED" as const } } };

  try {
    listings = await prisma.product.findMany({
      where: {
        isActive: true,
        isOrderable: true,
        category: {
          isOrderable: true,
        },
        ...approvedSupplierWhere,
      },
      include: { category: true, brandRef: true, pricingTiers: { orderBy: { minQty: "asc" } } },
      orderBy: { updatedAt: "desc" },
    });
  } catch (error) {
    if (!isMissingPricingSchemaError(error)) throw error;
    await ensurePricingSchema();
    try {
      listings = await prisma.product.findMany({
        where: {
          isActive: true,
          isOrderable: true,
          category: {
            isOrderable: true,
          },
          ...approvedSupplierWhere,
        },
        include: { category: true, brandRef: true, pricingTiers: { orderBy: { minQty: "asc" } } },
        orderBy: { updatedAt: "desc" },
      });
    } catch {
      listings = await prisma.product.findMany({
        where: {
          isActive: true,
          ...approvedSupplierWhere,
        },
        include: { category: true, brandRef: true },
        orderBy: { updatedAt: "desc" },
      });
    }
  }

  return transformRawListingsToPublic(listings, options);
}

// Admin-Configurable Product Markup and Cross-Supplier Resolution for a batch of raw product listings.
// Extracted so both the full catalogue endpoint (getPublicSupplierListings) and the scoped single-product
// endpoint (getPublicSupplierProductById) share the exact same pricing, tier, markup, grouping, and image logic.
async function transformRawListingsToPublic(
  listings: any[],
  options?: { fullImages?: boolean }
): Promise<any[]> {
  if (!listings || listings.length === 0) return [];

  // Filter out any products or categories where customer ordering has been disabled by admin
  const orderableListings = listings.filter(
    (item: any) => item.isOrderable !== false && item.category?.isOrderable !== false
  );
  if (orderableListings.length === 0) return [];

  // Admin-Configurable Product Markup — buyer-facing PLP/PDP display price
  // fix: `/products` and the product detail page previously showed the
  // supplier's own raw price, while only the cart (GET /api/builder/cart)
  // and checkout/order actually applied markup — a visible mismatch once a
  // non-zero markup is configured. Resolve the effective markup percentage
  // for every distinct product/category in THIS listing batch in ONE query
  // (never N+1/N*tiers per-product queries), then look each one up
  // in-memory below via the SAME resolveEffectiveMarkupPercent()
  // PRODUCT -> CATEGORY -> GLOBAL precedence every other buyer-price-
  // setting call site already uses.
  const distinctProductIds = Array.from(new Set(orderableListings.map((p: any) => p.id)));
  const distinctCategoryIds = Array.from(new Set(orderableListings.map((p: any) => p.categoryId)));
  const markupRows = await prisma.markupSetting.findMany({
    where: {
      OR: [
        { scope: "PRODUCT", scopeId: { in: distinctProductIds } },
        { scope: "CATEGORY", scopeId: { in: distinctCategoryIds } },
        { scope: "GLOBAL", scopeId: null },
      ],
    },
  });
  const toMarkupTier = (scope: string, scopeId: string | null) => {
    const row = markupRows.find((r: any) => r.scope === scope && r.scopeId === scopeId);
    return row ? { percentage: Number(row.percentage), isEnabled: row.isEnabled } : null;
  };
  const globalMarkupTier = toMarkupTier("GLOBAL", null);

  function resolveBuyerPrice(productId: string, categoryId: string, supplierPrice: number): number {
    const percent = resolveEffectiveMarkupPercent({
      product: toMarkupTier("PRODUCT", productId),
      category: toMarkupTier("CATEGORY", categoryId),
      global: globalMarkupTier,
    });
    if (percent === null || !isValidSupplierPrice(supplierPrice)) return supplierPrice;
    return calculateMarkup({ supplierUnitPrice: supplierPrice, markupPercent: percent }).buyerUnitPrice;
  }

  const mapped = orderableListings.map((product: any) => {
    const fallbackMaxQty = product.maxServiceableQty ?? product.stock;
    const pricingTiers = Array.isArray(product.pricingTiers) && product.pricingTiers.length > 0
      ? product.pricingTiers
      : [
        {
          minQty: 1,
          maxQty: fallbackMaxQty,
          tierPrice: product.basePrice,
        },
      ];

    // IMPORTANT: markedUpTiers/the display fields derived from it below are
    // ONLY used for PLP/PDP rendering — the separate `pricingTiersRaw`/
    // `basePriceRaw` fields (the single source of truth for cart-add/
    // checkout price RESOLUTION, see apps/web/app/api/builder/cart/items/
    // route.ts's toResolutionCandidate and apps/web/lib/order-checkout.ts)
    // remain the untouched, raw supplier price — those call sites already
    // apply markup themselves at their own authoritative moment. Marking
    // those up here too would double-apply markup.
    const markedUpTiers = pricingTiers.map((tier: any) => ({
      minQty: tier.minQty,
      maxQty: tier.maxQty,
      tierPrice: resolveBuyerPrice(product.id, product.categoryId, Number(tier.tierPrice)),
    }));
    const buyerBasePrice = resolveBuyerPrice(product.id, product.categoryId, Number(product.basePrice));

    return {
      id: product.id,
      supplierId: product.supplierId,
      canonicalProductId: product.canonicalProductId ?? null,
      name: product.name,
      description: product.description ?? null,
      category: product.category?.name ?? "",
      // BUG-01 fix: expose a real brand value on public listings (previously
      // absent, forcing the builder-side brand filter to hack-match against
      // name+grade substrings). Prefers the FK-linked Brand master-data
      // record; falls back to the deprecated free-text `brand` column for
      // any legacy rows created before brandRef existed.
      brand: product.brandRef?.name ?? product.brand ?? "",
      grade: product.grade ?? "NA",
      // Physical size/diameter spec (e.g. "8mm") — null when the product
      // has no distinct size. Exposed so the buyer-facing PLP/PDP can
      // display it alongside grade (see the CanonicalProduct grouping fix
      // this field was added for in resolveCanonicalAssignment()).
      sizeLabel: product.sizeLabel ?? null,
      unit: product.unit,
      // Buyer-facing display price — marked up (see resolveBuyerPrice
      // above). `_basePriceRaw` below (feeding cart-add/checkout
      // resolution) deliberately stays the untouched supplier price.
      price: `${formatProductPrice(buyerBasePrice.toString())} / ${product.unit}`,
      stock: `${product.stock} ${product.unit}`,
      maxServiceableQty: `${fallbackMaxQty} ${product.unit}`,
      active: product.isActive,
      isOrderable: product.isOrderable !== false && product.category?.isOrderable !== false,
      categoryOrderable: product.category?.isOrderable !== false,
      // BUG-04 fix: expose updatedAt so the builder-side "Newest" sort option
      // has real data to sort against.
      updatedAt: product.updatedAt ? product.updatedAt.toISOString() : null,
      // Kept as the RAW (possibly empty) supplier-uploaded images here —
      // deliberately NOT defaulted to a category fallback photo at this
      // per-listing stage. Cross-supplier canonical grouping below needs to
      // tell a genuine supplier upload apart from "nobody uploaded a photo"
      // so it can borrow a sibling listing's real photo before ever falling
      // back to a generic category image (see resolveGroupImages()).
      images: Array.isArray(product.images) ? product.images : [],
      // Buyer-facing tier prices (marked up) — shown on the PDP's "Pricing
      // tiers" list and used by EnquiryPanel's pre-cart estimate. See
      // `_pricingTiersRaw` below for the untouched supplier tiers cart-add/
      // checkout resolution actually uses.
      pricingTiers: markedUpTiers.map((tier: any) => ({
        minQty: String(tier.minQty),
        maxQty: String(tier.maxQty),
        price: String(tier.tierPrice),
      })),

      // Raw numeric fields kept alongside the formatted display fields above
      // (which existing consumers rely on) so the cross-supplier resolution
      // engine below can compute headline/grouped pricing without re-parsing
      // formatted strings. These remain the UNTOUCHED supplier price —
      // apps/web's cart-add/checkout re-resolution (toResolutionCandidate /
      // order-checkout.ts) reads these exact field names and applies markup
      // itself at that authoritative moment; marking these up here would
      // double-apply markup there.
      _basePriceRaw: Number(product.basePrice),
      _stockRaw: Number(product.stock),
      _maxServiceableQtyRaw: Number(fallbackMaxQty),
      _pricingTiersRaw: pricingTiers.map((tier: any) => ({
        minQty: Number(tier.minQty),
        maxQty: Number(tier.maxQty),
        tierPrice: Number(tier.tierPrice),
      })),
      // Buyer-facing (marked-up) parallel copies of the two fields above —
      // used ONLY to build the display-only `candidates` array below
      // (headline/range/startingPrice computation). Never exposed in the
      // public API response itself (stripped alongside the other
      // underscore-prefixed fields).
      _markedUpBasePrice: buyerBasePrice,
      _markedUpPricingTiersRaw: markedUpTiers.map((tier: any) => ({
        minQty: Number(tier.minQty),
        maxQty: Number(tier.maxQty),
        tierPrice: Number(tier.tierPrice),
      })),
    };
  });

  // Cross-supplier canonical grouping (spec: "Product Discovery Duplicate
  // Listings — Cross-Supplier Price Resolution"): group listings that
  // represent the same physical product (same canonicalProductId) and
  // compute the lowest headline price + list of grouped listing ids, so the
  // builder discovery feed can collapse duplicates into a single card priced
  // at the lowest available price, while still returning every individual
  // listing (backward compatible for any consumer not yet updated).
  const groups = groupByCanonicalProduct(mapped as any);

  return mapped.map((listing: any) => {
    const groupKey = listing.canonicalProductId ?? listing.id;
    const group = groups.get(groupKey) ?? [listing];

    // Display-only candidates — uses the marked-up (buyer-facing) price
    // copies, NOT item._basePriceRaw/_pricingTiersRaw (those remain the
    // untouched supplier price, reserved for cart-add/checkout resolution
    // below). headline/range/startingPrice are purely PLP/PDP display
    // computations, so they must reflect what the buyer will actually see
    // and be charged, consistent with the cart/checkout price.
    const candidates: ResolutionCandidate[] = group.map((item: any) => ({
      listingId: item.id,
      supplierId: item.supplierId,
      basePrice: item._markedUpBasePrice,
      stock: item._stockRaw,
      maxServiceableQty: item._maxServiceableQtyRaw,
      pricingTiers: item._markedUpPricingTiersRaw,
      isActive: item.active,
    }));

    const headline = resolveHeadlinePrice(candidates);
    const range = resolvePriceRange(candidates);
    // PLP "Starting from ₹Xxx" display price (REQ: product-listing price
    // display change) — the true minimum valid price across every supplier
    // in the group AND every one of their price tiers, so a lower price that
    // only exists in a higher-quantity tier is still surfaced. Deliberately
    // separate from `range`/`headline` above, which are quantity=1-only and
    // continue to drive order/checkout/quotation pricing unchanged.
    const startingPrice = resolveMinimumDisplayPrice(candidates);

    const {
      _basePriceRaw,
      _stockRaw,
      _maxServiceableQtyRaw,
      _pricingTiersRaw,
      _markedUpBasePrice,
      _markedUpPricingTiersRaw,
      ...publicFields
    } = listing;

    // S04/S09 FIX — root cause of the base-price/tier-pricing inconsistency
    // between the Product page, Cart, and Order: this function's internal
    // raw numeric fields are named with an underscore prefix
    // (_basePriceRaw/_stockRaw/_maxServiceableQtyRaw/_pricingTiersRaw,
    // destructured and stripped out above), but apps/web's cart-add
    // (app/api/builder/cart/items/route.ts) and checkout re-resolution
    // (lib/order-checkout.ts) — the ONLY code that determines the
    // authoritative unit price written into CartItem.resolvedUnitPrice and
    // OrderItem.unitPrice — reads these same values under the NON-prefixed
    // names basePriceRaw/stockRaw/maxServiceableQtyRaw/pricingTiersRaw.
    // Since this public API response never emitted those exact field
    // names, they were always `undefined` on the apps/web side, so
    // toResolutionCandidate() there silently fell back to treating every
    // listing as having NO pricing tiers at all (an implicit single
    // "1..maxServiceableQty" tier at basePrice) — meaning every
    // Add-to-Cart and checkout/order price resolution completely bypassed
    // whatever tier pricing the supplier actually configured, while the
    // PLP "Starting from ₹X" price (startingPrice below) stayed correct
    // because it is computed server-side, here, BEFORE this stripping step.
    //
    // Fix: republish the exact same already-computed raw values under the
    // field names apps/web already expects, instead of only using them
    // internally and discarding them. This does NOT change tier-pricing
    // selection/calculation in any way (resolveLowestPriceForQuantity /
    // effectiveTierForQuantity are untouched) — it only ensures the data
    // those existing functions need to run correctly is actually present
    // once this response crosses the network boundary into apps/web.
    const basePriceRaw = _basePriceRaw;
    const stockRaw = _stockRaw;
    const maxServiceableQtyRaw = _maxServiceableQtyRaw;
    const pricingTiersRaw = _pricingTiersRaw;

    // Cross-supplier photo resolution: when multiple suppliers share this
    // canonical group, prefer a genuinely supplier-uploaded photo over the
    // generic category fallback whenever *any* group member has one — so a
    // builder never sees the default emoji/stock image just because the
    // specific listing surfaced as the group's headline happens to be from
    // a supplier who hasn't uploaded a photo yet.
    //   - Exactly one supplier has uploaded photos -> show that supplier's photo.
    //   - Multiple suppliers have uploaded photos -> show whichever supplier's
    //     photo was uploaded/updated most recently (Product.updatedAt).
    //   - No supplier in the group has uploaded a photo -> generic category
    //     fallback image (unchanged prior behavior).
    const images = resolveGroupImages(
      group,
      {
        category: listing.category,
        brand: listing.brand,
        name: listing.name,
      },
      options
    );

    return {
      ...publicFields,
      images,
      groupedListingIds: group.map((item: any) => item.id),
      headlinePrice: headline
        ? `${formatProductPrice(headline.unitPrice)} / ${listing.unit}`
        : publicFields.price,
      headlineSupplierId: headline?.supplierId ?? listing.supplierId,
      // Min–max price range across the canonical group's active listings
      // (REQ-02). Raw numeric values (not formatted strings) so consumers
      // can format/compare as needed; null when unresolvable (no active
      // candidates), mirroring headline's fallback behavior.
      minPrice: range ? range.minPrice : null,
      maxPrice: range ? range.maxPrice : null,
      // "Starting from ₹Xxx" PLP display price — see resolveMinimumDisplayPrice()
      // doc comment. Null when unresolvable (no active candidates/no valid
      // tier price), mirroring headline/range's fallback behavior — the PLP
      // must show the existing "price unavailable" state rather than ₹0.
      startingPrice,
      // S04/S09 FIX: raw numeric pricing fields (THIS listing's own
      // supplier/product values — unrelated to the cross-supplier
      // headline/range/startingPrice above), exposed under the exact field
      // names apps/supplier's own ResolutionCandidate construction uses
      // internally (see `candidates` above) and apps/web's
      // toResolutionCandidate() in app/api/builder/cart/items/route.ts and
      // lib/order-checkout.ts already expect. This is the single
      // authoritative Product.basePrice/PricingTier data for cart-add and
      // checkout/order unit-price resolution to consume — no new price
      // field, no duplicated calculation, just making the existing
      // server-computed values actually reach the consumer that needs them.
      basePriceRaw,
      stockRaw,
      maxServiceableQtyRaw,
      pricingTiersRaw,
    };
  });
}

// Picks the effective image set for a canonical group of listings (see call
// site above for the exact rule). `updatedAt` is used as the "uploaded at"
// signal since Product has no separate per-image timestamp — editing a
// listing's `images` field goes through the same `product.update()` call
// that bumps `updatedAt` (Prisma `@updatedAt`), so the most recently updated
// group member with a non-empty `images` array is the most recently
// uploaded photo.
function resolveGroupImages(
  group: any[],
  fallback: { category?: string | null; brand?: string | null; name?: string | null },
  _options?: { fullImages?: boolean }
): string[] {
  const withImages = group.filter((item) => Array.isArray(item.images) && item.images.length > 0);

  if (withImages.length === 0) {
    return [getProductImage(fallback)];
  }

  const mostRecentlyUploaded = withImages.reduce((latest, candidate) => {
    const latestTime = latest.updatedAt ? new Date(latest.updatedAt).getTime() : 0;
    const candidateTime = candidate.updatedAt ? new Date(candidate.updatedAt).getTime() : 0;
    return candidateTime >= latestTime ? candidate : latest;
  });

  const validImages = Array.isArray(mostRecentlyUploaded.images)
    ? mostRecentlyUploaded.images.filter((img: any) => typeof img === "string" && img.trim().length > 0)
    : [];

  return validImages.length > 0 ? validImages : [getProductImage(fallback)];
}

export async function getPublicSupplierProductById(id: string): Promise<{
  displayListing: any;
  siblings: any[];
} | null> {
  if (!id || typeof id !== "string") {
    return null;
  }

  await ensurePricingSchema();
  const approvedSupplierWhere = { supplier: { user: { kycStatus: "APPROVED" as const } } };
  // Step A — Fetch the requested listing directly from the database
  let requestedProduct: any = null;
  try {
    requestedProduct = await prisma.product.findFirst({
      where: {
        OR: [{ id }, { slug: id }],
        isActive: true,
        ...approvedSupplierWhere,
      },
      include: { category: true, brandRef: true, pricingTiers: { orderBy: { minQty: "asc" } } },
    });
  } catch (error) {
    if (!isMissingPricingSchemaError(error)) throw error;
    await ensurePricingSchema();
    try {
      requestedProduct = await prisma.product.findFirst({
        where: {
          OR: [{ id }, { slug: id }],
          isActive: true,
          ...approvedSupplierWhere,
        },
        include: { category: true, brandRef: true, pricingTiers: { orderBy: { minQty: "asc" } } },
      });
    } catch {
      requestedProduct = await prisma.product.findFirst({
        where: {
          OR: [{ id }, { slug: id }],
          isActive: true,
          ...approvedSupplierWhere,
        },
        include: { category: true, brandRef: true },
      });
    }
  }

  // If the product does not exist, is inactive, or has ordering disabled, return null immediately without loading the catalogue
  if (
    !requestedProduct ||
    requestedProduct.isOrderable === false ||
    requestedProduct.category?.isOrderable === false
  ) {
    return null;
  }

  // Step B — Fetch only the required grouped listings belonging to the same canonical product
  let groupProducts: any[] = [];
  if (
    requestedProduct.canonicalProductId &&
    typeof requestedProduct.canonicalProductId === "string" &&
    requestedProduct.canonicalProductId.trim() !== ""
  ) {
    try {
      groupProducts = await prisma.product.findMany({
        where: {
          canonicalProductId: requestedProduct.canonicalProductId,
          isActive: true,
          isOrderable: true,
          category: { isOrderable: true },
        },
        include: { category: true, brandRef: true, pricingTiers: { orderBy: { minQty: "asc" } } },
        orderBy: { updatedAt: "desc" },
      });
    } catch (error) {
      if (!isMissingPricingSchemaError(error)) throw error;
      groupProducts = await prisma.product.findMany({
        where: {
          canonicalProductId: requestedProduct.canonicalProductId,
          isActive: true,
          isOrderable: true,
          category: { isOrderable: true },
        },
        include: { category: true, brandRef: true },
        orderBy: { updatedAt: "desc" },
      });
    }

    if (!groupProducts.some((p: any) => p.id === requestedProduct.id)) {
      groupProducts.unshift(requestedProduct);
    }
  } else {
    groupProducts = [requestedProduct];
  }

  // Step C — Transform ONLY this product group with full images preserved for PDP rendering
  const transformedListings = await transformRawListingsToPublic(groupProducts, { fullImages: true });

  const requested = transformedListings.find((item: any) => item.id === requestedProduct.id);
  if (!requested) return null;

  const groupedIds =
    requested.groupedListingIds && requested.groupedListingIds.length > 0
      ? requested.groupedListingIds
      : [requested.id];

  const siblings = transformedListings.filter((item: any) => groupedIds.includes(item.id));
  const headline = requested.headlineSupplierId
    ? siblings.find((item: any) => item.supplierId === requested.headlineSupplierId) ?? requested
    : requested;

  const displayListing = {
    ...headline,
    price: requested.headlinePrice || headline.price,
    images: requested.images && requested.images.length > 0 ? requested.images : headline.images,
  };

  return { displayListing, siblings };
}

export type RevalidationTarget = {
  tags?: string[];
  paths?: string[];
};

/**
 * Notifies the Buyer Web App to invalidate its Next.js Data Cache tags and
 * App Router Route paths when a supplier creates, updates, or reprices a product listing.
 *
 * Requirements (Phase 1 Pre-Deployment Defect Fixes):
 * 1. Dedicated secret: Requires INTERNAL_REVALIDATION_SECRET (never falls back to NEXTAUTH_SECRET).
 * 2. Diagnostics: Inspects response.ok and logs clear warnings on non-2xx or network errors (never logs secrets).
 * 3. Non-blocking: Errors are caught and logged so supplier mutations are never aborted.
 * 4. Dual invalidation: Invalidate both Next.js Data Cache tags AND App Router page paths (e.g. /products).
 */
export async function notifyBuyerCatalogueUpdated(
  target?: string[] | RevalidationTarget
) {
  const secret = process.env.INTERNAL_REVALIDATION_SECRET;
  if (!secret) {
    console.warn(
      "[revalidate-webhook] Notice: INTERNAL_REVALIDATION_SECRET is not configured; skipping buyer cache invalidation webhook. Cache will expire via 300s TTL."
    );
    return;
  }

  const webUrl =
    process.env.BUILDER_APP_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    process.env.NEXT_PUBLIC_WEB_URL ||
    "https://buildohub.in";

  let tags: string[] = ["catalog-listings"];
  let paths: string[] = ["/products"];

  if (Array.isArray(target)) {
    tags = target;
  } else if (target && typeof target === "object") {
    if (Array.isArray(target.tags) && target.tags.length > 0) {
      tags = target.tags;
    }
    if (Array.isArray(target.paths) && target.paths.length > 0) {
      paths = target.paths;
    }
  }

  try {
    const response = await fetch(`${webUrl}/api/revalidate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-revalidate-secret": secret,
      },
      body: JSON.stringify({ tags, paths }),
      signal: AbortSignal.timeout(3000),
    });

    if (!response.ok) {
      const errorBody = await response.text().catch(() => "");
      console.warn(
        `[revalidate-webhook] Buyer revalidation returned HTTP ${response.status}: ${errorBody.slice(0, 200)}`
      );
    }
  } catch (error: any) {
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      console.warn("[revalidate-webhook] Buyer revalidation request timed out after 3000ms");
    } else {
      console.warn(
        "[revalidate-webhook] Buyer revalidation request failed:",
        error instanceof Error ? error.message : String(error)
      );
    }
  }
}



export type SupplierListingRow = {
  id: string;
  name: string;
  description?: string | null;
  category: string;
  grade: string;
  unit: string;
  price: string;
  stock: string;
  maxServiceableQty: string;
  active: boolean;
};

export async function getSupplierListingById(id: string, email: string) {
  const { supplierProfile } = await ensureSupplierContext(email);

  let product: any;
  try {
    product = await prisma.product.findFirst({
      where: { id, supplierId: supplierProfile.id },
      include: { category: true, pricingTiers: { orderBy: { minQty: "asc" } } },
    });
  } catch (error) {
    if (!isMissingPricingSchemaError(error)) throw error;
    await ensurePricingSchema();
    try {
      product = await prisma.product.findFirst({
        where: { id, supplierId: supplierProfile.id },
        include: { category: true, pricingTiers: { orderBy: { minQty: "asc" } } },
      });
    } catch {
      product = await prisma.product.findFirst({
        where: { id, supplierId: supplierProfile.id },
        include: { category: true },
      });
    }

    if (product) {
      product = {
        ...product,
        maxServiceableQty: product.maxServiceableQty ?? product.stock,
        pricingTiers:
          product.pricingTiers && product.pricingTiers.length > 0
            ? product.pricingTiers
            : [
              {
                minQty: 1,
                maxQty: product.stock,
                tierPrice: product.basePrice,
              },
            ],
      };
    }
  }

  if (!product) return null;

  return {
    id: product.id,
    title: product.name,
    category: product.category.name,
    grade: product.grade ?? "",
    sizeLabel: product.sizeLabel ?? "",
    unit: product.unit,
    maxServiceableQty: String(product.maxServiceableQty ?? product.stock),
    price: product.basePrice.toString(),
    brand: product.brand ?? "",
    description: product.description ?? "",
    pricingTiers: product.pricingTiers.map((tier: any) => ({
      minQty: String(tier.minQty),
      maxQty: String(tier.maxQty),
      price: tier.tierPrice.toString(),
    })),
    aggregationEnabled: Boolean(product.aggregationEnabled),
    aggregationPriceTiers: Array.isArray(product.aggregationPriceTiers) ? product.aggregationPriceTiers : [],
    aggregationWindowDays: product.aggregationWindowDays ?? 7,
    images: Array.isArray(product.images) ? product.images : [],
  };
}


/**
 * Inserts a single append-only PriceSnapshot row (source: LISTING) whenever a
 * supplier creates a listing or changes its price from the Supplier Portal.
 * Mirrors `ListingsService.recordPriceSnapshot` in `apps/api` (used by the
 * WhatsApp price-update flow) so price history is captured consistently
 * regardless of which surface the supplier used to make the change. Never
 * updates/deletes existing rows — every call creates a brand new record —
 * and is deliberately fire-and-forget so a snapshot failure never blocks the
 * listing create/update the supplier is waiting on.
 */
async function recordPriceSnapshot(params: {
  productId: string;
  supplierId: string;
  canonicalProductId: string | null;
  price: number;
  unit?: string | null;
  region?: string | null;
}): Promise<void> {
  await prisma.priceSnapshot.create({
    data: {
      productId: params.productId,
      supplierId: params.supplierId,
      canonicalProductId: params.canonicalProductId ?? undefined,
      price: params.price,
      unit: params.unit ?? undefined,
      region: params.region ?? undefined,
      source: "LISTING",
    },
  });
}

function parsePositiveQuantity(value: string | number, field: string) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0.0001) {
    throw new Error(`${field} must be at least 0.0001`);
  }
  return parsed;
}

function parsePositiveInt(value: string, field: string) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${field} must be a positive whole number`);
  }
  return parsed;
}

function parsePositivePrice(value: string, field: string) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${field} must be a positive number`);
  }
  return parsed;
}

function normalizePricingTiers(tiers: PricingTierInput[] | undefined, maxServiceableQty: number, basePrice: number) {
  if (!tiers || tiers.length === 0) {
    return [
      {
        minQty: 0.0001,
        maxQty: maxServiceableQty,
        tierPrice: basePrice,
      },
    ];
  }

  const normalized = tiers.map((tier, index) => {
    const minQty = parsePositiveQuantity(tier.minQty, `Tier ${index + 1} minimum quantity`);
    const maxQty = parsePositiveQuantity(tier.maxQty, `Tier ${index + 1} maximum quantity`);
    const tierPrice = parsePositivePrice(tier.price, `Tier ${index + 1} price`);

    if (minQty > maxQty) {
      throw new Error(`Tier ${index + 1} minimum quantity cannot exceed maximum quantity`);
    }

    return { minQty, maxQty, tierPrice };
  });

  normalized.sort((left, right) => left.minQty - right.minQty);

  if (normalized[0].minQty > 1 || normalized[0].minQty < 0.0001) {
    throw new Error("The first pricing tier must start at a quantity between 0.0001 and 1");
  }

  for (let index = 1; index < normalized.length; index += 1) {
    const previous = normalized[index - 1];
    const current = normalized[index];
    if (current.minQty < previous.maxQty || current.minQty > previous.maxQty + 1) {
      throw new Error("Pricing tiers must be contiguous with no gaps or overlaps");
    }
  }

  if (normalized[normalized.length - 1].maxQty !== maxServiceableQty) {
    throw new Error("The final pricing tier must end at Maximum Serviceable Quantity");
  }

  return normalized;
}

// Derives a short unit code from a free-text unit label, mirroring
// `apps/api/src/admin/catalog/catalog.service.ts`'s `shortCode` helper so a
// supplier-entered unit (e.g. "Metric Ton") gets a sensible code (e.g. "MET-TON")
// when it's added to the shared Unit master-data list for the first time.
function shortUnitCode(label: string): string {
  const cleaned = label.trim().toUpperCase();
  if (cleaned.length <= 8 && !cleaned.includes(" ")) return cleaned;
  return cleaned
    .split(/\s+/)
    .map((word) => word.slice(0, 3))
    .join("-")
    .slice(0, 12);
}

// Resolves Brand/Grade/Unit free-text values to their FK ids, and finds-or-creates
// the CanonicalProduct row that groups this listing with any other supplier's
// listing for the "same" product (category + brand + grade + unit). Mirrors the
// logic in packages/db/scripts/backfill-catalog-master-data.js so canonicalKey
// stays consistent between the one-off backfill and ongoing listing writes.
//
// Suppliers are free to type a brand/grade/unit that isn't already in the
// shared master-data list (ListingForm now uses free-text inputs with
// autocomplete suggestions rather than closed dropdowns) — when no existing
// row matches by name (case-insensitively), a new Brand/Grade/Unit row is
// created here so it's immediately available for autocomplete on this and
// every other supplier's next listing, mirroring the admin Catalog service's
// create-if-missing behavior.
async function resolveCanonicalAssignment(
  transaction: any,
  params: {
    categoryId: string;
    categoryName: string;
    brandName?: string | null;
    gradeName?: string | null;
    // Normalized free-text size/diameter (e.g. "8mm"). Included in the
    // canonicalKey below so two listings that only differ by size (same
    // category/brand/grade/unit) are never merged into the same
    // CanonicalProduct — see that model's doc comment in schema.prisma.
    sizeLabel?: string | null;
    unitValue: string;
    title: string;
  }
) {
  const { categoryId, categoryName, brandName, gradeName, sizeLabel, unitValue, title } = params;

  let brandId: string | null = null;
  if (brandName && brandName.trim()) {
    let trimmed = brandName.trim();
    if (trimmed.toLowerCase() === "vizag" || (title && title.toLowerCase().includes("vizag steel"))) {
      trimmed = "Vizag Steel";
    }
    const brand = await transaction.brand.findFirst({ where: { name: { equals: trimmed, mode: "insensitive" } } });
    if (brand) {
      brandId = brand.id;
    } else {
      const created = await transaction.brand.create({
        data: { name: trimmed, slug: slugify(trimmed) },
      });
      brandId = created.id;
    }
  }

  let gradeId: string | null = null;
  if (gradeName && gradeName.trim()) {
    const trimmed = gradeName.trim();
    const grade = await transaction.grade.findFirst({ where: { name: { equals: trimmed, mode: "insensitive" } } });
    if (grade) {
      gradeId = grade.id;
    } else {
      const created = await transaction.grade.create({
        data: { name: trimmed, slug: slugify(trimmed) },
      });
      gradeId = created.id;
    }
  }

  let unitId: string | null = null;
  if (unitValue && unitValue.trim()) {
    const trimmed = unitValue.trim();
    const unit = await transaction.unit.findFirst({
      where: {
        OR: [
          { code: { equals: trimmed, mode: "insensitive" } },
          { name: { equals: trimmed, mode: "insensitive" } },
        ],
      },
    });
    if (unit) {
      unitId = unit.id;
    } else {
      const created = await transaction.unit.create({
        data: { name: trimmed, code: shortUnitCode(trimmed) },
      });
      unitId = created.id;
    }
  }

  // Normalized the same way regardless of whether this exact string has
  // been seen before — unlike brand/grade/unit, size is NOT its own FK
  // master-data table (free-text is sufficient: there is no autocomplete/
  // reuse benefit to a separate Size entity), so it participates in the
  // key as a plain normalized string rather than an id.
  const normalizedSizeLabel = sizeLabel && sizeLabel.trim() ? sizeLabel.trim() : null;

  const canonicalKey = [
    categoryId,
    brandId ?? "none",
    gradeId ?? "none",
    unitId ?? "none",
    normalizedSizeLabel ?? "none",
  ].join(":");

  let canonical = await transaction.canonicalProduct.findUnique({ where: { canonicalKey } });
  if (!canonical) {
    const canonicalTitle =
      [categoryName, brandName, gradeName, normalizedSizeLabel].filter(Boolean).join(" ") || title;
    canonical = await transaction.canonicalProduct.create({
      data: {
        canonicalKey,
        categoryId,
        brandId: brandId ?? undefined,
        gradeId: gradeId ?? undefined,
        unitId: unitId ?? undefined,
        sizeLabel: normalizedSizeLabel ?? undefined,
        title: canonicalTitle,
      },
    });
  }

  return { brandId, gradeId, unitId, canonicalProductId: canonical.id as string };
}

export async function createSupplierListing(input: ListingInput, email: string) {
  const { user, supplierProfile } = await ensureSupplierContext(email);
  assertSupplierApproved(user.kycStatus, "list products");
  const categoryName = input.category.trim();
  const category = await prisma.category.upsert({
    where: { slug: slugify(categoryName) },
    update: { name: categoryName },
    create: { name: categoryName, slug: slugify(categoryName) },
  });

  const slugBase = slugify(input.title);
  const suffix = Math.random().toString(36).slice(2, 7);
  const basePrice = parsePositivePrice(input.price, "Base Price");
  const maxServiceableQty = parsePositiveQuantity(input.maxServiceableQty, "Maximum Serviceable Quantity");
  const pricingTiers = normalizePricingTiers(input.pricingTiers, maxServiceableQty, basePrice);

  const createWithPricingSchema = () =>
    prisma.$transaction(async (transaction) => {
      const assignment = await resolveCanonicalAssignment(transaction, {
        categoryId: category.id,
        categoryName: category.name,
        brandName: input.brand,
        gradeName: input.grade,
        sizeLabel: input.sizeLabel,
        unitValue: input.unit,
        title: input.title,
      });

      const product = await transaction.product.create({
        data: {
          supplierId: supplierProfile.id,
          categoryId: category.id,
          name: input.title.trim(),
          slug: `${slugBase}-${suffix}`,
          brand: input.brand?.trim() || null,
          grade: input.grade.trim() || null,
          sizeLabel: input.sizeLabel?.trim() || null,
          brandId: assignment.brandId ?? undefined,
          gradeId: assignment.gradeId ?? undefined,
          unitId: assignment.unitId ?? undefined,
          canonicalProductId: assignment.canonicalProductId,
          description: input.description?.trim() || null,
          unit: input.unit.trim().toUpperCase(),
          basePrice,
          stock: maxServiceableQty,
          maxServiceableQty,
          images: Array.isArray(input.images) ? input.images.filter((url) => url.trim().length > 0) : [],
          isActive: true,
        },
      });


      await transaction.pricingTier.createMany({
        data: pricingTiers.map((tier) => ({
          productId: product.id,
          minQty: tier.minQty,
          maxQty: tier.maxQty,
          tierPrice: tier.tierPrice,
        })),
      });

      return product;
    });

  let product: any;
  try {
    product = await createWithPricingSchema();
  } catch (error) {
    if (!isMissingPricingSchemaError(error)) throw error;
    await ensurePricingSchema();
    product = await createWithPricingSchema();
  }

  // Price-discovery snapshot hook (additive, non-blocking): capture the
  // listing's initial price as the first PriceSnapshot row for this Product.
  // Never blocks/affects listing creation on failure.
  void recordPriceSnapshot({
    productId: product.id,
    supplierId: product.supplierId,
    canonicalProductId: product.canonicalProductId,
    price: Number(product.basePrice),
    unit: product.unit,
    region: supplierProfile.region,
  }).catch((error) => {
    console.error(`Failed to record price snapshot for new listing ${product.id}:`, error);
  });

  void notifyBuyerCatalogueUpdated({
    tags: ["catalog-listings", `product-${product.id}`],
    paths: ["/products", `/products/${product.id}`],
  });
  return product;
}

export async function updateSupplierListing(id: string, input: ListingInput, email: string) {
  const { user, supplierProfile } = await ensureSupplierContext(email);
  assertSupplierApproved(user.kycStatus, "update product listings");
  const existing = await getSupplierListingById(id, email);
  if (!existing) return null;

  const categoryName = input.category.trim();
  const category = await prisma.category.upsert({
    where: { slug: slugify(categoryName) },
    update: { name: categoryName },
    create: { name: categoryName, slug: slugify(categoryName) },
  });

  const basePrice = parsePositivePrice(input.price, "Base Price");
  const maxServiceableQty = parsePositiveQuantity(input.maxServiceableQty, "Maximum Serviceable Quantity");
  const pricingTiers = normalizePricingTiers(input.pricingTiers, maxServiceableQty, basePrice);

  const updateWithPricingSchema = () =>
    prisma.$transaction(async (transaction) => {
      const assignment = await resolveCanonicalAssignment(transaction, {
        categoryId: category.id,
        categoryName: category.name,
        brandName: input.brand,
        gradeName: input.grade,
        sizeLabel: input.sizeLabel,
        unitValue: input.unit,
        title: input.title,
      });

      const product = await transaction.product.update({
        where: { id },
        data: {
          categoryId: category.id,
          name: input.title.trim(),
          brand: input.brand?.trim() || null,
          grade: input.grade.trim() || null,
          sizeLabel: input.sizeLabel?.trim() || null,
          brandId: assignment.brandId ?? undefined,
          gradeId: assignment.gradeId ?? undefined,
          unitId: assignment.unitId ?? undefined,
          canonicalProductId: assignment.canonicalProductId,
          description: input.description?.trim() || null,
          unit: input.unit.trim().toUpperCase(),
          basePrice,
          stock: maxServiceableQty,
          maxServiceableQty,
          ...(Array.isArray(input.images)
            ? { images: input.images.filter((url) => url.trim().length > 0) }
            : {}),
        },
      });


      await transaction.pricingTier.deleteMany({ where: { productId: id } });
      await transaction.pricingTier.createMany({
        data: pricingTiers.map((tier) => ({
          productId: id,
          minQty: tier.minQty,
          maxQty: tier.maxQty,
          tierPrice: tier.tierPrice,
        })),
      });

      return product;
    });

  let product: any;
  try {
    product = await updateWithPricingSchema();
  } catch (error) {
    if (!isMissingPricingSchemaError(error)) throw error;
    await ensurePricingSchema();
    product = await updateWithPricingSchema();
  }

  // Price-discovery snapshot hook (additive, non-blocking): capture every
  // actual price change (repricing) as a new PriceSnapshot row — a supplier
  // can reprice/edit a listing at any time, even after it has been
  // published, and every such repricing is recorded here as append-only
  // price history (never updates/deletes prior rows).
  const previousPrice = Number(existing.price);
  const newPrice = Number(product.basePrice);
  if (newPrice !== previousPrice) {
    void recordPriceSnapshot({
      productId: product.id,
      supplierId: product.supplierId,
      canonicalProductId: product.canonicalProductId,
      price: newPrice,
      unit: product.unit,
      region: supplierProfile.region,
    }).catch((error) => {
      console.error(`Failed to record price snapshot for listing ${product.id}:`, error);
    });
  }

  void notifyBuyerCatalogueUpdated({
    tags: ["catalog-listings", `product-${product.id}`],
    paths: ["/products", `/products/${product.id}`],
  });
  return product;
}

export async function getSupplierOrders(email: string): Promise<SupplierOrderRow[]> {
  const { supplierProfile } = await ensureSupplierContext(email);

  const items = await prisma.orderItem.findMany({
    where: {
      supplierId: supplierProfile.id,
      order: {
        status: {
          in: ["PROCESSING", "DISPATCHED", "OUT_FOR_DELIVERY", "DELIVERED"],
        },
        OR: [
          { selectedSupplierId: null },
          { selectedSupplierId: supplierProfile.id },
        ],
      },
    },
    include: { order: { include: { user: true } }, product: { include: { brandRef: true } } },
    orderBy: { order: { createdAt: "desc" } },
  });

  // Consolidate multi-item orders into a single order row per parent order
  const orderGroups = new Map<string, { order: any; items: any[] }>();
  for (const item of items) {
    let group = orderGroups.get(item.orderId);
    if (!group) {
      group = { order: item.order, items: [] };
      orderGroups.set(item.orderId, group);
    }
    group.items.push(item);
  }

  let idx = 0;
  const result: SupplierOrderRow[] = [];
  for (const [orderId, { order, items: orderItems }] of orderGroups.entries()) {
    const mappedItems: SupplierOrderItemRow[] = orderItems.map((item: any) => ({
      id: item.id,
      material: item.product.name,
      // S06: Brand resolution prefers the FK-linked Brand master-data record
      // (product.brandRef), falling back to the deprecated free-text
      // `product.brand` column for legacy rows created before brandRef
      // existed. `null` (never `undefined`/empty string) when the product
      // genuinely has no brand, so the UI can omit the row entirely.
      brand: item.product.brandRef?.name ?? item.product.brand ?? null,
      qty: `${item.quantity} ${item.product.unit}`,
    }));

    const firstItem = mappedItems[0];
    result.push({
      id: orderId,
      // S15: canonical supplier-facing Order reference (orderNumber ??
      // enquiryId, never the raw `id` above) — see
      // apps/supplier/lib/order-display.ts.
      displayOrderNumber: resolveSupplierOrderReference(order),
      buyer: getBuyerDisplayName(order.user.name ?? order.user.phone, order.user.id, idx++),
      material: firstItem?.material ?? "",
      brand: firstItem?.brand ?? null,
      qty: firstItem?.qty ?? "",
      status: order.status,
      isAggregated: Boolean(order.isAggregated),
      aggregationPoolId: order.aggregationPoolId ?? null,
      itemsCount: mappedItems.length,
      items: mappedItems,
    });
  }

  return result;
}

export type SupplierOrderItemRow = {
  id: string;
  material: string;
  brand: string | null;
  qty: string;
};

export type SupplierOrderRow = {
  id: string;
  // S15: canonical supplier-facing Order reference — see
  // apps/supplier/lib/order-display.ts. Resolved server-side so every
  // consumer renders the exact same label without re-implementing the
  // orderNumber ?? enquiryId fallback.
  displayOrderNumber: string;
  buyer: string;
  material: string;
  // S06: null when the product has no brand on record — never "undefined"/"".
  brand: string | null;
  qty: string;
  status: OrderStatus;
  isAggregated?: boolean;
  aggregationPoolId?: string | null;
  itemsCount: number;
  items: SupplierOrderItemRow[];
};


export type SupplierTrackingStep = {
  id: string;
  label: string;
  status: OrderStatus;
  // S11: the authoritative event timestamp for this tracking entry — reuses
  // the existing OrderTracking.recordedAt column (the row's own event time,
  // never Order.updatedAt) rather than inventing a new timestamp source.
  // ISO 8601 UTC string; the UI converts to the project's existing en-IN
  // display convention at render time.
  recordedAt: string;
};

export type SupplierOrderPurchaseOrderSummary = {
  id: string;
  poNumber: string;
  status: "DRAFT" | "ISSUED" | "ACKNOWLEDGED" | "FULFILLED";
  version: number;
  approvedAt: string | null;
  exportUrl: string;
};

export type SupplierOrderItemDetail = {
  id: string;
  material: string;
  brand: string | null;
  quantity: string;
  rawQuantity: number;
  unit: string;
  askPrice: string;
  unitPrice: number;
};

export type SupplierOrderDetail = {
  id: string;
  // S15: canonical supplier-facing Order reference — see
  // apps/supplier/lib/order-display.ts. Resolved server-side so the
  // detail page/modal render the exact same label as the order list and
  // dashboard queue for the same Order.
  displayOrderNumber: string;
  buyer: string;
  deliveryDate: string;
  quantity: string;
  material: string;
  status: OrderStatus;
  isClosedToSupplier?: boolean;
  closureReason?: string | null;
  // C34: surfaced so the order detail page can disable/hide "Mark
  // Delivered" client-side when payment isn't settled yet — a UI-level
  // convenience only; the authoritative enforcement is the server-side
  // guard in updateSupplierOrderStatus below, which rejects the transition
  // regardless of what the UI shows.
  paymentStatus: "PENDING" | "PENDING_VERIFICATION" | "PAID" | "FAILED" | "REFUNDED";
  tracking: SupplierTrackingStep[];
  purchaseOrder: SupplierOrderPurchaseOrderSummary | null;
  // REQ-06: the minimum price of the builder-facing price range at enquiry
  // time — the only price figure surfaced to the supplier. Falls back to
  // unitPrice for legacy orders created before this field existed.
  askPrice: string;
  // Whether the order is ready for dispatch (or already dispatched/delivered).
  // Until RFQ is confirmed and order is ready for dispatch, site name and
  // address are withheld from the supplier and only sitePincode is surfaced.
  isReadyForDispatch: boolean;
  sitePincode: string | null;
  // The builder's construction Site this order is for — only surfaced to
  // the supplier once the order is confirmed and ready for dispatch.
  siteName: string | null;
  deliveryAddress: string | null;
  // S06: null when the product has no brand on record — never "undefined"/"".
  brand: string | null;
  // Duplicate supplier-action fix: true only when this enquiry has a
  // genuine competing-supplier RFQ (more than one eligible candidate for at
  // least one of this supplier's line items) — see
  // hasMultipleEligibleCandidates's doc comment above. Drives mutually
  // exclusive rendering of "Review & Submit Quotation" (true) vs.
  // "Confirm/Decline Enquiry" (false) on the order detail page; always
  // false once the order is no longer PLACED (no further supplier choice to
  // make either way).
  requiresQuotation: boolean;
  // Admin-Confirmed Freight / Buyer Final Confirmation / Payment-Gated
  // Dispatch — UI-level convenience only (see updateSupplierOrderStatus's
  // own authoritative checkOrderDispatchEligibility call). Null means
  // "Mark Dispatched" is not currently blocked by this gate (either the
  // order isn't PROCESSING yet, or every dispatch requirement is already
  // satisfied) — a non-null string is the specific, human-readable reason
  // the server would currently reject a dispatch attempt.
  dispatchBlockedReason: string | null;
  itemsCount: number;
  items: SupplierOrderItemDetail[];
};

// Supplier RFQ Price Revision & GST-Inclusive Order Value — a single
// quotable RFQ line item (one per OrderItem this supplier is currently
// assigned to for the enquiry), with the GST breakdown computed from
// whichever unit price is currently in effect (the supplier's own prior
// submitted SupplierQuote, if any, otherwise the existing tier-resolved
// catalogue price per spec §3).
export type RfqQuotationLine = {
  lineItemId: string;
  productName: string;
  brand: string | null;
  quantity: number;
  unit: string;
  gstRatePercent: number;
  // Pre-populated per spec §3: the supplier's own prior SupplierQuote price
  // for this RFQ if one exists, otherwise the existing tier-resolved
  // catalogue price. The supplier may edit this before submitting.
  initialUnitPrice: number;
  lineSubtotal: number;
  gstAmount: number;
  lineTotal: number;
};

export type RfqQuotationContext = {
  enquiryId: string;
  // Display-only Meaningful Enquiry ID — falls back to the raw order id for
  // pre-migration orders (see Order.enquiryId's doc comment in schema.prisma).
  displayEnquiryId: string;
  // False once the enquiry's quote selection has already been finalized, or
  // the enquiry has moved to CANCELLED — the UI must not allow submission
  // and should show "This RFQ is no longer available for quotation."
  quotable: boolean;
  // True when this supplier has already submitted a SupplierQuote for all of
  // their line items on this enquiry.
  hasSubmittedQuote: boolean;
  lines: RfqQuotationLine[];
  subtotal: number;
  gstAmount: number;
  grandTotal: number;
  freightCharges: number | null;
  loadingCharges: number | null;
  unloadingCharges: number | null;
  otherCharges: number | null;
  dispatchDate: string | null;
  chargesSubtotal: number;
  chargesGstAmount: number;
  chargesTotal: number;
};



export type SupplierRfqCard = {
  id: string;
  // Meaningful Enquiry ID (e.g. "ABC-SITE01-000123") — only set for
  // source==="ENQUIRY" cards (real QuickRequest rows have no equivalent
  // human-readable id). See packages/db/lib/enquiry-id.ts. Falls back to
  // `id` for pre-migration orders.
  enquiryId?: string;
  material: string;
  quantity: string;
  pincode: string;
  dueBy: string;
  latestQuote: {
    price: string;
    validUntil: string | null;
  } | null;
  hasSubmittedQuote?: boolean;
  // "RFQ": a real QuickRequest row — respond via the existing Quote form
  // (POST /api/supplier/rfqs/:id/quote).
  // "ENQUIRY": a PLACED order/enquiry surfaced here so this page is never
  // empty just because no builder-facing flow currently creates
  // QuickRequest rows (see comment on getSupplierRfqs below) — the correct
  // supplier action for these is Confirm/Decline on the order detail page,
  // not the Quote form, so the UI must route these differently.
  source: "RFQ" | "ENQUIRY";
};

// Duplicate supplier-action fix (Orders: "Review and Submit Quotation" vs.
// "Confirm Enquiry"): an enquiry only has a genuine competing-supplier RFQ
// when at least one of this supplier's line items has MORE THAN ONE eligible
// candidate row (OrderItemSupplierCandidate — see schema.prisma's doc
// comment on the multi-supplier fan-out). A single eligible candidate (the
// common case — most enquiries are resolved to exactly one supplier at
// checkout time, see order-checkout.ts's `candidates: item.candidates.length
// > 0 ? {...} : undefined`) means there is no cross-supplier bidding to
// resolve, so the supplier may confirm directly at the existing ask price —
// exactly the already-tested, already-shipped single-supplier "Confirm
// Enquiry" path (see order-status-update-gst.spec.ts). Only when genuinely
// competing candidates exist should the supplier be routed through the
// quotation form instead of straight to Confirm/Decline, so the two actions
// are never offered together for the same enquiry.
async function hasMultipleEligibleCandidates(orderId: string, supplierId: string): Promise<boolean> {
  const items = await prisma.orderItem.findMany({
    where: {
      orderId,
      OR: [
        { supplierId },
        { candidates: { some: { supplierId } } },
      ],
    },
    select: { candidates: { select: { id: true } } },
  });
  return items.some((item: any) => item.candidates.length > 1);
}

export async function getSupplierOrderDetail(orderId: string, email: string): Promise<SupplierOrderDetail | null> {
  const { supplierProfile } = await ensureSupplierContext(email);

  // Fetch all items for this order and supplier so multi-item orders are fully represented
  let items = await prisma.orderItem.findMany({
    where: {
      orderId,
      OR: [
        { supplierId: supplierProfile.id },
        { candidates: { some: { supplierId: supplierProfile.id } } },
      ],
    },
    include: {
      order: {
        include: {
          user: true,
          tracking: { orderBy: { recordedAt: "asc" } },
          site: { select: { pincode: true } },
        },
      },
      product: { include: { brandRef: true, category: { select: { name: true } } } },
      candidates: {
        where: { supplierId: supplierProfile.id },
        select: { unitPrice: true, status: true, declineReason: true, respondedAt: true },
      },
    },
  });

  items = sortLineItemsByCartOrder(items, (item: any) => ({
    sortOrder: item.sortOrder ?? null,
    productName: item.product?.name ?? null,
    category: item.product?.category?.name ?? null,
  }));

  // Fallback to findFirst if findMany returned empty or without order relation (e.g. in test stubs where only findFirst is mocked or findMany is stubbed for hasMultipleEligibleCandidates)
  if (!items.length || !items[0]?.order) {
    const single = await prisma.orderItem.findFirst({
      where: {
        orderId,
        OR: [
          { supplierId: supplierProfile.id },
          { candidates: { some: { supplierId: supplierProfile.id } } },
        ],
      },
      include: {
        order: {
          include: {
            user: true,
            tracking: { orderBy: { recordedAt: "asc" } },
            site: { select: { pincode: true } },
          },
        },
        product: { include: { brandRef: true, category: { select: { name: true } } } },
        candidates: {
          where: { supplierId: supplierProfile.id },
          select: { unitPrice: true, status: true, declineReason: true, respondedAt: true },
        },
      },
    });
    if (single) items = [single];
  }

  if (!items.length || !items[0]?.order) return null;

  const item = items[0];

  const candidate = (item as any).candidates?.[0];
  const isSelectedSupplier = Boolean(
    item.order?.selectedSupplierId
      ? item.order.selectedSupplierId === supplierProfile.id
      : item.supplierId === supplierProfile.id
  );

  const isClosedToSupplier =
    !isSelectedSupplier &&
    Boolean(
      // 1. Order was awarded to a different supplier
      (item.order?.selectedSupplierId && item.order.selectedSupplierId !== supplierProfile.id) ||
      // 2. This supplier's candidate entry was declined or closed
      (candidate && candidate.status === "DECLINED") ||
      // 3. Line item belongs to a different supplier and order is past PLACED
      (item.supplierId && item.supplierId !== supplierProfile.id && item.order?.status !== "PLACED") ||
      // 4. Supplier was only a pending candidate, but the order progressed past PLACED
      (candidate && candidate.status === "PENDING" && item.order?.status !== "PLACED")
    );

  const closureReason = isClosedToSupplier
    ? candidate?.declineReason || GENERIC_ORDER_CLOSURE_REASON
    : null;

  // Surface the PO number issued by the builder (if any) so it can be shown inside the
  // order details overlay, alongside a link to download it as PDF.
  const purchaseOrder = isClosedToSupplier
    ? null
    : await prisma.purchaseOrder.findFirst({
      where: { orderId, supplierId: supplierProfile.id },
      orderBy: { createdAt: "desc" },
    });

  // Duplicate supplier-action fix: only relevant while the enquiry is still
  // awaiting this supplier's decision — once it has moved past PLACED there
  // is no longer a choice between quoting and confirming either way.
  const requiresQuotation =
    !isClosedToSupplier && item.order.status === "PLACED"
      ? await hasMultipleEligibleCandidates(orderId, supplierProfile.id)
      : false;

  // Admin-Confirmed Freight / Buyer Final Confirmation / Payment-Gated
  // Dispatch — UI-level convenience only (the authoritative enforcement is
  // updateSupplierOrderStatus's own call to checkOrderDispatchEligibility
  // above): only computed while the order is PROCESSING, the one state
  // "Mark Dispatched" is ever offered from (see
  // lib/order-status-transitions.ts), so this never does unnecessary work
  // for an order already past that stage.
  const dispatchEligibility =
    !isClosedToSupplier && item.order.status === "PROCESSING"
      ? await checkOrderDispatchEligibility(prisma as any, orderId)
      : null;

  const isReadyForDispatch =
    !isClosedToSupplier &&
    (item.order.status === "DISPATCHED" ||
      item.order.status === "OUT_FOR_DELIVERY" ||
      item.order.status === "DELIVERED" ||
      (item.order.status === "PROCESSING" && dispatchEligibility?.eligible === true));

  const sitePincode = isClosedToSupplier
    ? null
    : resolveSitePincode(item.order.site, item.order.deliveryAddress);

  const mappedItems: SupplierOrderItemDetail[] = items.map((it: any) => {
    const rawUnitPrice = (it as any).candidates?.[0]?.unitPrice ?? (it as any).askPrice ?? it.unitPrice;
    return {
      id: it.id,
      material: it.product.name,
      brand: (it.product as any).brandRef?.name ?? it.product.brand ?? null,
      quantity: `${it.quantity} ${it.product.unit}`,
      rawQuantity: Number(it.quantity),
      unit: it.product.unit,
      askPrice: `${formatProductPrice(rawUnitPrice)} / ${it.product.unit}`,
      unitPrice: Number(rawUnitPrice),
    };
  });

  return {
    id: item.orderId,
    // S15: canonical supplier-facing Order reference (orderNumber ??
    // enquiryId, never the raw `id` above) — see
    // apps/supplier/lib/order-display.ts.
    displayOrderNumber: resolveSupplierOrderReference(item.order),
    buyer: getBuyerDisplayName(item.order.user.name ?? item.order.user.phone, item.order.user.id),
    deliveryDate: formatDate(item.deliveryDate ?? item.order.deliveryDate),
    quantity: mappedItems[0].quantity,
    material: mappedItems[0].material,
    status: isClosedToSupplier ? ("CANCELLED" as OrderStatus) : item.order.status,
    isClosedToSupplier,
    closureReason,
    paymentStatus: item.order.paymentStatus,
    askPrice: mappedItems.length === 1 ? mappedItems[0].askPrice : "—",
    isReadyForDispatch,
    sitePincode,
    // Site name and street address are never exposed to suppliers — only sitePincode is shown.
    siteName: null,
    deliveryAddress: null,
    // S06: see getSupplierOrders's brand resolution comment above — same
    // FK-first, free-text-fallback, null-when-absent rule.
    brand: mappedItems[0].brand,
    requiresQuotation,
    // Admin-Confirmed Freight / Buyer Final Confirmation / Payment-Gated
    // Dispatch — null while the order isn't PROCESSING (dispatch isn't a
    // relevant action yet), otherwise the specific reason "Mark Dispatched"
    // would currently be rejected by the server (e.g. "invoice not yet
    // confirmed", "₹X still outstanding"), or null once every requirement
    // is satisfied. UI-level only — see OrderStatusActions.tsx.
    dispatchBlockedReason: dispatchEligibility && !dispatchEligibility.eligible ? dispatchEligibility.reason : null,
    itemsCount: mappedItems.length,
    items: mappedItems,
    tracking: isClosedToSupplier
      ? [
        {
          id: `closed-${item.orderId}`,
          label: `Enquiry Closed: ${closureReason}`,
          status: "CANCELLED" as OrderStatus,
          recordedAt: (
            candidate?.respondedAt ??
            item.order.updatedAt ??
            new Date()
          ).toISOString(),
        },
      ]
      : item.order.tracking.map((entry: any) => ({
        id: entry.id,
        label: sanitizeOrderTrackingNote(entry.note) ?? humanizeToken(entry.status),
        status: entry.status,
        // S11: OrderTracking.recordedAt is the authoritative timestamp for
        // this event (set at row-creation time, defaulting to now() —
        // packages/db/prisma/schema.prisma) — never Order.updatedAt.
        recordedAt: entry.recordedAt.toISOString(),
      })),
    purchaseOrder: purchaseOrder
      ? {
        id: purchaseOrder.id,
        poNumber: purchaseOrder.poNumber,
        status: purchaseOrder.status,
        version: purchaseOrder.version,
        approvedAt: purchaseOrder.approvedAt ? purchaseOrder.approvedAt.toISOString() : null,
        // Same-origin supplier-portal route (NOT apps/web's builder
        // route) — a supplier session can never satisfy the builder
        // app's builderId ownership check, and the two apps are separate
        // domains, so pointing here at a relative /api/builder/... path
        // 404'd. See
        // app/api/supplier/purchase-orders/[id]/export/route.ts's doc
        // comment.
        exportUrl: `/api/supplier/purchase-orders/${purchaseOrder.id}/export`,
      }
      : null,
  };
}

// Supplier RFQ Price Revision & GST-Inclusive Order Value (spec §1-§9).
//
// Returns every RFQ/enquiry line item this supplier is currently assigned
// to (OrderItem.supplierId === this supplier — the active PENDING candidate
// in the multi-supplier fan-out), pre-populated with:
//   - the supplier's own most recent prior SupplierQuote.unitPrice for this
//     RFQ, if one exists (so reopening the RFQ shows what was last entered —
//     spec §17's "at minimum... reopening the RFQ should show the
//     previously entered prices", the only draft-like persistence this
//     app already has), otherwise
//   - the existing tier-resolved catalogue price for this quantity (spec
//     §3 — "use that as the initial value"), via the SAME
//     resolveLowestPriceForQuantity used everywhere else prices are
//     resolved for a given quantity.
// GST is resolved per line item from OrderItem.taxRatePercent (falling back
// to DEFAULT_TAX_RATE_PERCENT via calculateLineGst — never hard-coded).
export async function getEnquiryQuotationContext(enquiryId: string, email: string): Promise<RfqQuotationContext | null> {
  await ensurePricingSchema();
  const { user, supplierProfile } = await ensureSupplierContext(email);
  if (!isSupplierApproved(user.kycStatus)) {
    return null;
  }

  const order = await prisma.order.findUnique({
    where: { id: enquiryId },
    include: {
      items: {
        where: {
          OR: [
            { supplierId: supplierProfile.id },
            { candidates: { some: { supplierId: supplierProfile.id } } },
          ],
        },
        include: {
          product: {
            include: {
              brandRef: true,
              category: { select: { name: true } },
              pricingTiers: { select: { minQty: true, maxQty: true, tierPrice: true } },
            },
          },
          candidates: {
            where: { supplierId: supplierProfile.id },
            select: { unitPrice: true },
          },
          supplierQuotes: {
            where: { supplierId: supplierProfile.id },
            orderBy: { createdAt: "desc" },
            take: 1,
          },
        },
      },
    },
  });

  if (!order || order.items.length === 0) return null;

  const quotable = !order.quoteSelectionCompletedAt && order.status !== "CANCELLED";

  const lines: RfqQuotationLine[] = sortLineItemsByCartOrder(order.items, (item: any) => ({
    sortOrder: item.sortOrder ?? null,
    productName: item.product?.name ?? null,
    category: item.product?.category?.name ?? null,
  })).map((item: any) => {
    const priorQuote = item.supplierQuotes[0];

    let initialUnitPrice: number;
    if (priorQuote) {
      initialUnitPrice = Number(priorQuote.unitPrice);
    } else if (item.candidates && item.candidates.length > 0 && item.candidates[0].unitPrice != null) {
      initialUnitPrice = Number(item.candidates[0].unitPrice);
    } else {
      const candidate: ResolutionCandidate = {
        listingId: item.productId,
        supplierId: supplierProfile.id,
        basePrice: Number(item.product.basePrice),
        stock: item.product.stock,
        maxServiceableQty: item.product.maxServiceableQty ?? item.product.stock,
        pricingTiers: item.product.pricingTiers.map((tier: any) => ({
          minQty: tier.minQty,
          maxQty: tier.maxQty,
          tierPrice: Number(tier.tierPrice),
        })),
        isActive: item.product.isActive,
      };
      const resolution = resolveLowestPriceForQuantity([candidate], item.quantity);
      initialUnitPrice = resolution?.unitPrice ?? Number(item.unitPrice);
    }

    const gstRatePercent = item.taxRatePercent !== null && item.taxRatePercent !== undefined ? Number(item.taxRatePercent) : null;
    const gst = calculateLineGst({ quantity: item.quantity, unitPrice: initialUnitPrice, gstRatePercent });

    return {
      lineItemId: item.id,
      productName: item.product.name,
      brand: item.product.brandRef?.name ?? item.product.brand ?? null,
      quantity: item.quantity,
      unit: item.product.unit,
      gstRatePercent: gst.gstRatePercent,
      initialUnitPrice: gst.unitPrice,
      lineSubtotal: gst.lineSubtotal,
      gstAmount: gst.gstAmount,
      lineTotal: gst.lineTotal,
    };
  });

  const subtotal = lines.reduce((sum, line) => sum + line.lineSubtotal, 0);
  const productGstAmountTotal = lines.reduce((sum, line) => sum + line.gstAmount, 0);
  const hasSubmittedQuote =
    order.items.length > 0 && order.items.every((item: any) => item.supplierQuotes && item.supplierQuotes.length > 0);

  const latestQuoteWithExtras = order.items
    .map((item: any) => item.supplierQuotes?.[0])
    .find((q: any) => q != null);

  const freightCharges =
    latestQuoteWithExtras?.freightCharges != null ? Number(latestQuoteWithExtras.freightCharges) : null;
  const loadingCharges =
    latestQuoteWithExtras?.loadingCharges != null ? Number(latestQuoteWithExtras.loadingCharges) : null;
  const unloadingCharges =
    latestQuoteWithExtras?.unloadingCharges != null ? Number(latestQuoteWithExtras.unloadingCharges) : null;
  const otherCharges =
    latestQuoteWithExtras?.otherCharges != null ? Number(latestQuoteWithExtras.otherCharges) : null;
  const dispatchDate = formatDispatchDateIn(latestQuoteWithExtras?.dispatchDate ?? null);

  const chargesGst = calculateQuoteChargesGst({
    freightCharges,
    loadingCharges,
    unloadingCharges,
    otherCharges,
  });
  const totalGst = roundCurrency(productGstAmountTotal + chargesGst.chargesGstAmount);
  const grandTotal = roundCurrency(subtotal + chargesGst.chargesSubtotal + totalGst);

  return {
    enquiryId,
    displayEnquiryId: order.enquiryId ?? enquiryId,
    quotable,
    hasSubmittedQuote,
    lines,
    subtotal: roundCurrency(subtotal),
    gstAmount: totalGst,
    grandTotal,
    freightCharges,
    loadingCharges,
    unloadingCharges,
    otherCharges,
    dispatchDate,
    chargesSubtotal: chargesGst.chargesSubtotal,
    chargesGstAmount: chargesGst.chargesGstAmount,
    chargesTotal: chargesGst.chargesTotal,
  };
}

// Multi-supplier fan-out: when the ACTING supplier declines (status ===
// "CANCELLED"), we must not immediately cancel the whole enquiry if other
// eligible candidate suppliers are still pending for any line item (see
// packages/db/prisma/schema.prisma OrderItemSupplierCandidate doc comment).
// Instead: mark this supplier's candidate row DECLINED for every item they
// are currently assigned to, promote the next-ranked PENDING candidate (if
// any) to become the new active supplier for that item, and only actually
// set Order.status = CANCELLED (and notify the builder) once every item has
// no more eligible candidates left (allCandidatesDeclined on all items).
async function declineOrderForSupplier(orderId: string, supplierId: string, reason?: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    // Admin-Configurable Product Markup: `product` (for categoryId) is
    // needed to resolve the applicable markup for a promoted candidate's
    // ORIGINAL (supplier-side) price — see the promotion branch below.
    include: {
      items: {
        include: {
          candidates: {
            orderBy: { rank: "asc" },
            include: { supplier: { select: { user: { select: { kycStatus: true } } } } },
          },
          product: { select: { categoryId: true } },
        },
      },
    },
  });
  if (!order) return null;

  const now = new Date();
  // Order-Total Synchronization: tracks whether any line's buyer-facing
  // unitPrice actually changed during this decline/promotion pass, so
  // Order.totalAmount can be resynced once, after the loop, from every
  // line's current (possibly just-promoted) price — mirrors the identical
  // pattern in createEnquiryLineQuotesForSupplier/BestPriceSelectionService.
  let pricingChanged = false;
  const promotedItemsBySupplier = new Map<string, string[]>();

  for (const item of order.items) {
    // Only act on items currently assigned to the declining supplier.
    if (item.supplierId !== supplierId) continue;

    // Mark this supplier's own candidate row declined (if one exists —
    // legacy items created before this feature may have no candidate rows).
    const ownCandidate = item.candidates.find((c) => c.supplierId === supplierId);
    if (ownCandidate) {
      await prisma.orderItemSupplierCandidate.update({
        where: { id: ownCandidate.id },
        data: { status: "DECLINED", declineReason: reason ?? null, respondedAt: now },
      });
    }

    const nextCandidate = item.candidates.find(
      (c: any) =>
        c.supplierId !== supplierId &&
        c.status === "PENDING" &&
        (c.supplier?.user?.kycStatus === undefined || isSupplierApproved(c.supplier?.user?.kycStatus))
    );

    if (nextCandidate) {
      // Admin-Configurable Product Markup: OrderItemSupplierCandidate.unitPrice
      // is the ORIGINAL, never-marked-up supplier price captured for this
      // candidate at checkout time (see apps/web/lib/order-checkout.ts's
      // `candidates: { create: ... unitPrice: candidate.unitPrice }`,
      // sourced from the cross-supplier price resolver, never from a
      // marked-up figure). Promoting this candidate onto OrderItem.unitPrice
      // (a BUYER-facing field) must therefore re-apply markup here — it must
      // never copy the candidate's raw price straight across, exactly like
      // every other authoritative buyer-price-setting call site.
      const supplierUnitPrice = Number(nextCandidate.unitPrice);
      const markup = await resolveMarkupForProduct(prisma as any, {
        productId: item.productId,
        categoryId: (item as any).product?.categoryId,
        supplierUnitPrice,
      }).catch(() => null);
      const resolved = markup ?? { supplierUnitPrice, buyerUnitPrice: supplierUnitPrice, markupPercent: 0, markupAmount: 0 };

      // Promote the next-ranked candidate — the item stays PENDING supplier
      // confirmation, just with a different supplier now assigned.
      await prisma.orderItem.update({
        where: { id: item.id },
        data: {
          supplierId: nextCandidate.supplierId,
          unitPrice: resolved.buyerUnitPrice,
          supplierUnitPrice: resolved.supplierUnitPrice,
          markupPercent: resolved.markupPercent,
          markupAmount: resolved.markupAmount,
          resolvedListingId: nextCandidate.listingId ?? undefined,
        },
      });
      pricingChanged = true;
      const list = promotedItemsBySupplier.get(nextCandidate.supplierId) ?? [];
      list.push(item.id);
      promotedItemsBySupplier.set(nextCandidate.supplierId, list);
    } else {
      // No more eligible candidates for this item.
      await prisma.orderItem.update({
        where: { id: item.id },
        data: { allCandidatesDeclined: true },
      });
    }
  }

  for (const [promotedSupplierId, promotedItemIds] of promotedItemsBySupplier.entries()) {
    waitUntil(
      notifySupplierOrderSubmittedForCandidate(orderId, promotedSupplierId).catch((error) => {
        console.error(`Failed to notify promoted supplier for order ${orderId}:`, error);
      })
    );
    waitUntil(
      (async () => {
        const dbMod = await import("@matsrc/db");
        if (typeof dbMod.notifySupplierRfqReceived === "function") {
          const dedupeSuffix =
            typeof dbMod.buildRfqPromotionDedupeSuffix === "function"
              ? dbMod.buildRfqPromotionDedupeSuffix(promotedItemIds)
              : `promoted:${promotedItemIds.length}`;
          await dbMod.notifySupplierRfqReceived(
            prisma as any,
            {
              orderId,
              orderItemIds: promotedItemIds,
              supplierIds: [promotedSupplierId],
              includeCandidates: false,
              dedupeSuffix,
            },
            (message) => console.log(`[supplier-rfq-received] ${message}`)
          );
        }
      })().catch((error) => {
        console.error(`Failed to send supplier_quote_alert for promoted order ${orderId}:`, error);
      })
    );
  }

  // Order-Total Synchronization: if any line's buyer-facing price changed
  // above (a promotion occurred), resync Order.totalAmount from the FULL,
  // current set of order lines — never leave it at the stale figure
  // computed before this decline/promotion. Mirrors the identical fix in
  // createEnquiryLineQuotesForSupplier / BestPriceSelectionService.
  if (pricingChanged) {
    const refreshedItemsForTotal = await prisma.orderItem.findMany({
      where: { orderId },
      select: { unitPrice: true, quantity: true },
    });
    const totalAmount = refreshedItemsForTotal.reduce((sum, i) => sum + Number(i.unitPrice) * i.quantity, 0);
    await prisma.order.update({
      where: { id: orderId },
      data: { totalAmount },
    });
  }

  const refreshed = await prisma.order.findUnique({
    where: { id: orderId },
    include: { items: true },
  });
  if (!refreshed) return null;

  const fullyDeclined = refreshed.items.every((item) => item.allCandidatesDeclined);

  if (fullyDeclined) {
    // Advance Balance reservation release: defensive/future-proofing — in
    // today's application flow a PLACED order (the only status this decline
    // path runs from) cannot yet have an advance reservation, but if that
    // ever changes, cancellation must never leave advance money permanently
    // RESERVED. Atomic with the cancellation itself — mirrors the identical
    // logic in apps/api's OrdersService.declineForSupplier.
    const cancelled = await prisma.$transaction(async (tx) => {
      const updatedOrder = await tx.order.update({
        where: { id: orderId },
        data: { status: "CANCELLED" },
      });

      await tx.orderTracking.create({
        data: {
          orderId,
          status: "CANCELLED",
          note: "All eligible suppliers declined this enquiry",
        },
      });

      const advanceAccount = await tx.customerAdvanceAccount.findFirst({
        where: { buyerId: order.userId },
        select: { id: true },
      });
      if (advanceAccount) {
        const locked = await lockAdvanceAccountRow(tx as any, advanceAccount.id);
        await releaseAdvanceReservation(tx as any, {
          orderId,
          createdBy: "system",
          currentAvailable: Number(locked.availableBalance),
          currentReserved: Number(locked.reservedBalance),
        });
      }

      return updatedOrder;
    });

    // Notification Engine — customer_order_status Meta WhatsApp template.
    // `order.status` above is the pre-fan-out status read at the top of
    // this function, before any candidate/order mutation — a genuine
    // transition into CANCELLED once every eligible supplier has declined.
    //
    // Scheduled via waitUntil() rather than a detached `void` promise — see
    // the doc comment on the equivalent call in updateSupplierOrderStatus
    // below for the full explanation of why this matters on Vercel.
    waitUntil(
      notifyCustomerOrderStatusChanged(prisma, {
        orderId,
        previousStatus: order.status as any,
        newStatus: "CANCELLED" as any,
      }).catch((error) => {
        console.error(`Failed to send customer_order_status notification for order ${orderId}:`, error);
      })
    );

    return cancelled;
  }

  // Not fully declined — order remains pending confirmation with the (possibly
  // newly-promoted) supplier(s); builder should NOT see a rejection message.
  await prisma.orderTracking.create({
    data: {
      orderId,
      status: "PLACED",
      note: "A supplier declined this enquiry; reassigned to the next eligible supplier",
    },
  });

  return refreshed;
}

// Best-effort "new enquiry" notification to a supplier who has just been
// promoted to active candidate for an OrderItem (mirrors the shape of
// apps/web/lib/notify.ts's notifySupplierOrderSubmitted, kept local to this
// app since apps/supplier cannot import from apps/web's lib folder).
async function notifySupplierOrderSubmittedForCandidate(orderId: string, supplierId: string): Promise<void> {
  const supplier = await prisma.supplierProfile.findUnique({
    where: { id: supplierId },
    include: { user: true },
  });
  if (!supplier?.user) return;

  const idempotencyKey = `supplier-enquiry-promoted:${orderId}:${supplierId}`;
  const existing = await prisma.notification.findFirst({ where: { idempotencyKey }, select: { id: true } });
  if (existing) return;

  const baseUrl = process.env.SUPPLIER_PORTAL_URL || "https://matsrc-supplier.vercel.app";
  const deepLink = `${baseUrl.replace(/\/$/, "")}/orders?respond=${orderId}`;
  const body = `A previous supplier declined an enquiry — you're next in line as the best-priced match. Enquiry ${orderId.slice(0, 8)}. View: ${deepLink}`;

  const notification = await prisma.notification.create({
    data: {
      userId: supplier.user.id,
      audience: "supplier",
      channel: "WHATSAPP",
      title: "New order received",
      body,
      status: "queued",
      idempotencyKey,
      variables: JSON.stringify({ orderId, deepLink }),
      retryCount: 0,
    },
  });

  const recipient = supplier.user.whatsappNumber?.trim() || supplier.user.phone?.trim();
  const result = recipient
    ? await sendWhatsAppMessage(recipient, body)
    : { error: "Supplier has no WhatsApp/phone number on file" };

  const success = "externalId" in result;
  await prisma.notification.update({
    where: { id: notification.id },
    data: success
      ? { status: "sent", externalId: result.externalId, deliveredAt: new Date() }
      : { status: "failed", failureReason: result.error, failedAt: new Date() },
  });
}

export async function updateSupplierOrderStatus(
  orderId: string,
  status: OrderStatus,
  actingSupplierId?: string,
  reason?: string
) {
  // Backend transition guard — mirrors the same state machine used to decide
  // which action buttons are shown on the order detail page
  // (components/supplier/OrderStatusActions.tsx), so an invalid transition
  // is rejected here even if the request bypasses the UI and hits this
  // function (or the underlying API route) directly. See
  // lib/order-status-transitions.ts for the single source of truth on valid
  // supplier-triggered transitions between the existing OrderStatus values.
  const current = await prisma.order.findUnique({
    where: { id: orderId },
    select: { status: true, paymentStatus: true, selectedSupplierId: true, enquiryId: true },
  });
  if (!current) {
    throw new Error("Order not found");
  }

  if (actingSupplierId) {
    const actingSupplier = await prisma.supplierProfile.findUnique({
      where: { id: actingSupplierId },
      select: { user: { select: { kycStatus: true } } },
    });
    const actingKycStatus = actingSupplier?.user?.kycStatus;
    if (!isSupplierApproved(actingKycStatus)) {
      const issuedPoCount = await prisma.purchaseOrder.count({
        where: {
          orderId,
          supplierId: actingSupplierId,
          status: { in: [...ISSUED_PO_STATUSES] },
        },
      });
      assertSupplierCanTransitionOrder({
        kycStatus: actingKycStatus,
        currentStatus: current.status,
        nextStatus: status,
        hasIssuedPo: issuedPoCount > 0,
      });
    }
  }

  // Competing supplier protection: If the order has already been assigned to another supplier,
  // do not allow other suppliers to proceed with or update the order.
  if (
    actingSupplierId &&
    current.selectedSupplierId &&
    current.selectedSupplierId !== actingSupplierId
  ) {
    throw new Error("This order is assigned to another supplier and cannot be updated.");
  }

  if (status === "DELIVERED") {
    throw new Error(
      "Suppliers cannot mark orders as delivered. Delivery receipt must be confirmed by the buyer upon physical inspection at the site."
    );
  }

  if (!isValidOrderStatusTransition(current.status, status)) {
    throw new Error(
      `Invalid order status transition: cannot move from ${current.status} to ${status}`
    );
  }

  // Duplicate supplier-action fix — backend enforcement: a genuine
  // competing-supplier RFQ (more than one eligible candidate on at least
  // one of this supplier's line items — see hasMultipleEligibleCandidates's
  // doc comment) must go through the quotation flow first; "Confirm
  // Enquiry" is only a valid direct action for the single-supplier case.
  // Mirrors the UI gating in getSupplierOrderDetail/OrderStatusActions so a
  // request that bypasses the UI (or a stale page) can never confirm an
  // enquiry that should have been quoted instead.
  if (status === "PROCESSING" && actingSupplierId) {
    const requiresQuotation = await hasMultipleEligibleCandidates(orderId, actingSupplierId);
    if (requiresQuotation) {
      throw new Error(
        "This enquiry has competing supplier quotes — submit a quotation instead of confirming directly."
      );
    }
  }


  // Admin-Confirmed Freight / Buyer Final Confirmation / Payment-Gated
  // Dispatch — server-side enforcement: an order must never be marked
  // DISPATCHED until an Admin has reviewed and CONFIRMED the
  // SupplierInvoice's freight/other charges AND the resulting
  // freight-inclusive final payable amount has been fully, verifiably
  // settled (never merely Order.paymentStatus === "PAID", which may still
  // reflect an earlier, pre-confirmation estimate — see
  // checkOrderDispatchEligibility's own doc comment for the full
  // rationale). This is the single authoritative place the supplier portal
  // transitions Order.status to DISPATCHED through (the "Mark Dispatched"
  // button -> PATCH /api/supplier/orders/:id -> this function), so gating
  // here blocks the transition even if a request bypasses the UI and calls
  // the API route directly. Mirrors the equivalent guard in apps/api's
  // OrdersService (src/supplier/orders/orders.service.ts) — both apps call
  // the SAME shared, framework-agnostic checkOrderDispatchEligibility
  // (packages/db/lib/order-dispatch-eligibility.ts) so there is exactly
  // one place this decision is computed.
  if (status === "DISPATCHED") {
    const eligibility = await checkOrderDispatchEligibility(prisma as any, orderId);
    if (!eligibility.eligible) {
      throw new Error(eligibility.reason);
    }
  }

  // Decline path: run the multi-supplier fan-out promote-or-cascade logic
  // instead of blindly setting Order.status = CANCELLED, so the builder only
  // sees a rejection once every eligible supplier has declined (per spec).
  if (status === "CANCELLED" && actingSupplierId) {
    const result = await declineOrderForSupplier(orderId, actingSupplierId, reason);
    if (result) return result;
  }

  const existing = await prisma.order.findUnique({
    where: { id: orderId },
    include: { items: { include: { product: true } } },
  });

  const additionalData: Record<string, unknown> = {};

  // Product-Level GST / GST-Inclusive Buyer Payable (Phase 3) — resolved
  // once, before the write transaction, exactly like
  // BestPriceSelectionService.selectAndFinalizeIfEligible. Only computed
  // for a genuine first-time PLACED -> PROCESSING confirmation through this
  // single-supplier path (mirrors the existing quoteSelectionCompletedAt
  // guard immediately below) — a retry/already-finalized order never
  // re-enters this branch, so markup/GST can never be re-resolved or
  // re-applied to an already-marked-up snapshot.
  let confirmationSnapshot: Awaited<ReturnType<typeof resolveOrderConfirmationSnapshot>> | null = null;

  // When the supplier confirms an enquiry directly (single-supplier flow, no competing
  // RFQ quotes), also finalize quote selection fields — mirrors what apps/api's
  // BestPriceSelectionService does for the multi-quote RFQ flow. Without this, the
  // builder-side Purchase Order generation (gated on quoteSelectionCompletedAt) never
  // unlocks for orders confirmed through this simpler supplier "Confirm Enquiry" action.
  if (
    status === "PROCESSING" &&
    existing &&
    !existing.quoteSelectionCompletedAt &&
    existing.items.length > 0
  ) {
    const supplierId = existing.items[0].supplierId;
    const allSameSupplier = existing.items.every((item) => item.supplierId === supplierId);
    const bestPriceTotal = existing.items.reduce(
      (sum, item) => sum + Number(item.unitPrice) * item.quantity,
      0
    );

    additionalData.selectedSupplierId = allSameSupplier ? supplierId : null;
    additionalData.bestPriceTotal = bestPriceTotal;
    additionalData.tentativeDeliveryDate =
      existing.tentativeDeliveryDate ??
      existing.deliveryDate ??
      new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
    additionalData.quoteSelectionCompletedAt = new Date();

    // Each OrderItem here already carries its checkout-time-resolved
    // markup snapshot (unitPrice is the marked-up buyer price;
    // supplierUnitPrice/markupPercent are the original/already-resolved
    // figures — see order-checkout.ts). GST is resolved fresh here, on top
    // of that already-resolved markup, never re-deriving markup itself.
    confirmationSnapshot = await resolveOrderConfirmationSnapshot(
      prisma as any,
      existing.items.map((item) => ({
        lineItemId: item.id,
        productId: item.productId,
        categoryId: item.product.categoryId,
        supplierUnitPrice: item.supplierUnitPrice !== null ? Number(item.supplierUnitPrice) : Number(item.unitPrice),
        markupPercent: item.markupPercent !== null ? Number(item.markupPercent) : 0,
        quantity: item.quantity,
      }))
    );

    if (!confirmationSnapshot.ok) {
      throw new Error(
        `Cannot confirm this enquiry: one or more products have no valid effective GST rate configured. ${JSON.stringify(
          confirmationSnapshot.errors
        )}`
      );
    }

    additionalData.taxAmount = confirmationSnapshot.snapshot.taxAmount;
    additionalData.finalPayableAmount = confirmationSnapshot.snapshot.finalPayableAmount;
    additionalData.advancePercent = confirmationSnapshot.snapshot.advancePercent;
    additionalData.requiredAdvanceAmount = confirmationSnapshot.snapshot.requiredAdvanceAmount;
  } else if (existing && existing.quoteSelectionCompletedAt) {
    // Legacy/retry safety: this order already has a frozen snapshot (or
    // predates this feature, in which case all four fields remain null —
    // see Order.taxAmount's schema doc comment). Validate FULL integrity
    // (order-level nullness/arithmetic AND per-line nullability/
    // reconciliation) on EVERY subsequent transition (not just a repeated
    // PROCESSING attempt) — NEVER recompute/overwrite — a confirmed
    // order's financial snapshot is immutable once set. `existing.items`
    // is already loaded above (include: { items: { include: { product } } }),
    // so this reuses that fetch rather than issuing a second query.
    const existingAdditionalCharges =
      Number((existing as any).freightCharges ?? 0) +
      Number((existing as any).loadingCharges ?? 0) +
      Number((existing as any).unloadingCharges ?? 0) +
      Number((existing as any).otherCharges ?? 0);
    assertFullOrderSnapshotIntegrity(
      orderId,
      {
        totalAmount: Number(existing.totalAmount),
        taxAmount: existing.taxAmount !== null ? Number(existing.taxAmount) : null,
        finalPayableAmount: existing.finalPayableAmount !== null ? Number(existing.finalPayableAmount) : null,
        advancePercent: existing.advancePercent !== null ? Number(existing.advancePercent) : null,
        requiredAdvanceAmount: existing.requiredAdvanceAmount !== null ? Number(existing.requiredAdvanceAmount) : null,
        additionalCharges: existingAdditionalCharges,
      },
      existing.items.map((item) => ({
        id: item.id,
        taxRatePercent: item.taxRatePercent !== null ? Number(item.taxRatePercent) : null,
        taxAmount: item.taxAmount !== null ? Number(item.taxAmount) : null,
      }))
    );
  }

  // Business Numbering (Buyer-Facing/Supplier-Facing PO Identity fix):
  // Order.orderNumber (the "OD/YYMM/SSSSS" business number — see
  // packages/db/lib/business-number.ts) is the buyer-facing document
  // number printed on the customer/builder portal's Purchase Order PDF
  // (apps/web's renderPoPdfContent in "BUYER" mode) — it must never be
  // confused with the separate PurchaseOrder.poNumber series the
  // supplier-facing document uses. apps/api's PaymentsService.approve and
  // OrdersService.updateStatus both already generate this atomically the
  // moment an order genuinely transitions PLACED -> PROCESSING; this
  // function is the supplier portal's OWN single-supplier "Confirm
  // Enquiry" path (no competing RFQ quotes) for that exact same
  // transition, and was previously missing this assignment entirely —
  // leaving orderNumber permanently null for every order confirmed
  // through this path, which silently fell back to displaying the
  // supplier's poNumber on the buyer-facing PDF instead of its own,
  // independent number. Generated inside the same transaction as the
  // status update (row-locked via generateOrderNumber's own FOR UPDATE on
  // the BusinessSequence row), so concurrent confirmations can never be
  // handed duplicate numbers, and a number already assigned (e.g. by a
  // retried/duplicate call) is never regenerated or overwritten.
  let order;
  try {
    order = await prisma.$transaction(async (tx) => {
      const existingOrderNumber = await tx.order.findUnique({
        where: { id: orderId },
        select: { orderNumber: true },
      });

      let orderNumber = existingOrderNumber?.orderNumber ?? null;
      if (!orderNumber && status === "PROCESSING") {
        orderNumber = await generateOrderNumber(tx as any);
      }

      if (confirmationSnapshot && confirmationSnapshot.ok) {
        // Concurrency guard — re-check eligibility immediately before the
        // write, inside the transaction: a conditional updateMany keyed on
        // quoteSelectionCompletedAt still being null (mirrors
        // BestPriceSelectionService.selectAndFinalizeIfEligible's identical
        // guard for the multi-supplier RFQ path). Only one concurrent
        // request can affect a row here; a losing request throws before
        // writing any OrderItem, so no line item is ever partially
        // updated by a request that lost this race.
        const claimed = await tx.order.updateMany({
          where: { id: orderId, quoteSelectionCompletedAt: null },
          data: { status, ...additionalData, ...(orderNumber ? { orderNumber } : {}) },
        });
        if (claimed.count === 0) {
          throw new ConcurrentConfirmationLostError(orderId);
        }

        const snapshotByLineItemId = new Map(
          confirmationSnapshot.snapshot.lines.map((line) => [line.lineItemId, line])
        );
        for (const item of existing!.items) {
          const lineSnapshot = snapshotByLineItemId.get(item.id);
          if (!lineSnapshot) continue;
          await tx.orderItem.update({
            where: { id: item.id },
            data: {
              taxRatePercent: lineSnapshot.taxRatePercent,
              taxAmount: lineSnapshot.taxAmount,
            },
          });
        }

        if (additionalData.selectedSupplierId) {
          await closeCompetingSuppliersForOrder(tx, {
            orderId,
            winningSupplierId: String(additionalData.selectedSupplierId),
            enquiryId: existing?.enquiryId,
          });
        }

        return tx.order.findUniqueOrThrow({ where: { id: orderId } });
      }

      if (additionalData.selectedSupplierId) {
        await closeCompetingSuppliersForOrder(tx, {
          orderId,
          winningSupplierId: String(additionalData.selectedSupplierId),
          enquiryId: existing?.enquiryId,
        });
      }

      return tx.order.update({
        where: { id: orderId },
        data: { status, ...additionalData, ...(orderNumber ? { orderNumber } : {}) },
      });
    });
  } catch (error) {
    if (error instanceof ConcurrentConfirmationLostError) {
      // Lost the race — a concurrent request already finalized this order.
      // Re-read fresh and return the winner's result rather than
      // surfacing an error, retrying the write ourselves, or sending a
      // second round of notifications for a transition this request did
      // not actually cause (mirrors BestPriceSelectionService's identical
      // handling).
      const finalized = await prisma.order.findUnique({
        where: { id: orderId },
        include: { items: { select: { id: true, taxRatePercent: true, taxAmount: true } } },
      });
      if (!finalized) throw error;
      // Validate the WINNER's full snapshot integrity (order-level +
      // per-line) before trusting it enough to return it as this
      // request's own result — a lost race must never blindly assume the
      // winning transaction produced a consistent result.
      const finalizedAdditionalCharges =
        Number((finalized as any).freightCharges ?? 0) +
        Number((finalized as any).loadingCharges ?? 0) +
        Number((finalized as any).unloadingCharges ?? 0) +
        Number((finalized as any).otherCharges ?? 0);
      assertFullOrderSnapshotIntegrity(
        orderId,
        {
          totalAmount: Number(finalized.totalAmount),
          taxAmount: finalized.taxAmount !== null ? Number(finalized.taxAmount) : null,
          finalPayableAmount: finalized.finalPayableAmount !== null ? Number(finalized.finalPayableAmount) : null,
          advancePercent: finalized.advancePercent !== null ? Number(finalized.advancePercent) : null,
          requiredAdvanceAmount:
            finalized.requiredAdvanceAmount !== null ? Number(finalized.requiredAdvanceAmount) : null,
          additionalCharges: finalizedAdditionalCharges,
        },
        finalized.items.map((item) => ({
          id: item.id,
          taxRatePercent: item.taxRatePercent !== null ? Number(item.taxRatePercent) : null,
          taxAmount: item.taxAmount !== null ? Number(item.taxAmount) : null,
        }))
      );
      return finalized;
    }
    throw error;
  }

  await prisma.orderTracking.create({
    data: {
      orderId,
      status,
      note: `Supplier marked order as ${humanizeToken(status)}`,
    },
  });

  // Notification Engine — customer_order_status Meta WhatsApp template
  // (see packages/db/lib/customer-order-status-notification.ts, the single
  // shared implementation also used by apps/api). Never blocks or affects
  // the status update above; `current.status` was read before this update,
  // so this is always a genuine transition. Replaces the previous
  // Twilio-based notifyBuilderOrderStatusUpdate call — see that function's
  // doc comment in ./notify.ts for why it was retired for this event.
  //
  // IMPORTANT — this is scheduled via Vercel's waitUntil() rather than a
  // detached `void somePromise.catch(...)`. This route runs as a Vercel
  // serverless function (apps/supplier/app/api/supplier/[...slug]/route.ts);
  // once the handler returns its NextResponse, Vercel is free to freeze or
  // tear down the invocation at any moment afterwards. A `void` promise
  // keeps running on the same event loop but has no guarantee it will be
  // given the chance to finish — in production this silently killed the
  // Meta Graph API round-trip for the 2nd/3rd status transition on an
  // order while the 1st happened to complete in time. waitUntil() tells
  // the Vercel runtime to keep the function instance alive until the
  // given promise settles, while still letting the HTTP response return
  // immediately without waiting for it.
  waitUntil(
    notifyCustomerOrderStatusChanged(prisma, {
      orderId,
      previousStatus: current.status as any,
      newStatus: status as any,
    }).catch((error) => {
      console.error(`Failed to send customer_order_status notification for order ${orderId}:`, error);
    })
  );

  // Notification Engine — payment_required WhatsApp template
  // (PAYMENT_REQUIRED event, Meta template ID 1457666726425273), via the
  // same shared, framework-agnostic notifyPaymentRequired()
  // (packages/db/lib/payment-required-notification.ts) also used by
  // apps/api — see that module's top doc comment for the full audit of why
  // this supplier-portal "Confirm Enquiry" transition is the correct,
  // narrow trigger (only PLACED -> PROCESSING while paymentStatus is still
  // PENDING; a safe no-op for every other transition/already-paid order,
  // re-checked fresh from the DB inside the function itself). Scheduled via
  // waitUntil() for the same Vercel-safety reason as the notification above.
  waitUntil(
    notifyPaymentRequired(prisma, {
      orderId,
      previousStatus: current.status as any,
      newStatus: status as any,
    }).catch((error) => {
      console.error(`Failed to send payment_required notification for order ${orderId}:`, error);
    })
  );

  return order;
}




// The "/rfqs" page is meant to show every open request awaiting this
// supplier's response. In practice, however, the builder-facing "Quick
// Material Request" form (apps/web/components/cart/QuickRequestForm.tsx)
// was rewired to submit straight into the ordinary cart/checkout enquiry
// pipeline (creating an Order/OrderItem, exactly like a normal cart
// checkout) rather than creating a QuickRequest row — and no other
// builder-facing UI calls POST /builder/rfqs either. So the QuickRequest
// table stays empty even though real enquiries keep arriving, and this page
// showed nothing while "Pending Enquiries" on the dashboard (sourced from
// PLACED OrderItems) correctly showed them.
//
// Fix: surface both sources here so the page reflects everything actually
// awaiting a supplier decision, exactly like "Pending Enquiries" already
// does — genuine QuickRequest RFQs (source: "RFQ", respond via the Quote
// form) alongside PLACED order enquiries (source: "ENQUIRY", respond via
// Confirm/Decline on the order detail page). No data is invented — each
// entry maps 1:1 to a real QuickRequest or a real pending OrderItem.
export async function getSupplierRfqs(email: string): Promise<SupplierRfqCard[]> {
  const { user, supplierProfile } = await ensureSupplierContext(email);
  if (!isSupplierApproved(user.kycStatus)) {
    return [];
  }

  const [rfqs, pendingEnquiryItems] = await Promise.all([
    prisma.quickRequest.findMany({
      include: {
        quotes: {
          where: { supplierId: supplierProfile.id },
          orderBy: { createdAt: "desc" },
          take: 1,
        },
      },
      orderBy: { createdAt: "desc" },
      take: 12,
    }),
    prisma.orderItem.findMany({
      where: {
        OR: [
          {
            supplierId: supplierProfile.id,
            order: {
              status: { in: ["PLACED", "PROCESSING"] },
              OR: [
                { selectedSupplierId: null },
                { selectedSupplierId: supplierProfile.id },
              ],
              paymentStatus: { not: "PAID" },
              purchaseOrders: { none: {} },
            },
          },
          {
            candidates: { some: { supplierId: supplierProfile.id, status: "PENDING" } },
            order: {
              status: "PLACED",
              selectedSupplierId: null,
              paymentStatus: { not: "PAID" },
              purchaseOrders: { none: {} },
            },
          },
        ],
      },
      include: {
        product: true,
        order: {
          select: {
            id: true,
            enquiryId: true,
            deliveryAddress: true,
            deliveryDate: true,
            site: { select: { pincode: true } },
          },
        },
        supplierQuotes: {
          where: { supplierId: supplierProfile.id },
          orderBy: { createdAt: "desc" },
          take: 1,
        },
      },
      orderBy: { order: { createdAt: "desc" } },
      take: 20,
    }),
  ]);

  const rfqCards: SupplierRfqCard[] = rfqs.map((rfq: any) => ({
    id: rfq.id,
    material: rfq.materialName,
    quantity: rfq.quantity,
    pincode: rfq.pincode,
    dueBy: formatDate(new Date(rfq.createdAt.getTime() + 24 * 60 * 60 * 1000)),
    latestQuote: rfq.quotes[0]
      ? {
        price: rfq.quotes[0].price.toString(),
        validUntil: rfq.quotes[0].validUntil?.toISOString() ?? null,
      }
      : null,
    source: "RFQ",
  }));

  const enquiryMap = new Map<string, any[]>();
  for (const item of pendingEnquiryItems) {
    let group = enquiryMap.get(item.orderId);
    if (!group) {
      group = [];
      enquiryMap.set(item.orderId, group);
    }
    group.push(item);
  }

  const enquiryCards: SupplierRfqCard[] = Array.from(enquiryMap.entries()).map(([orderId, groupItems]) => {
    const item = groupItems[0];
    const extraCount = groupItems.length - 1;
    const latestQuoteItem = groupItems.find((it) => it.supplierQuotes?.[0]);
    const latestQuote = latestQuoteItem?.supplierQuotes?.[0];
    return {
      id: orderId,
      enquiryId: item.order.enquiryId ?? orderId,
      material: extraCount > 0 ? `${item.product.name} (+${extraCount} more)` : item.product.name,
      quantity: extraCount > 0 ? `${groupItems.length} materials` : `${item.quantity} ${item.product.unit}`,
      // Expose only the destination pincode — never full delivery addresses or site names.
      pincode: resolveSitePincode(item.order.site, item.order.deliveryAddress) ?? "Not specified",
      dueBy: formatDate(item.deliveryDate ?? item.order.deliveryDate),
      latestQuote:
        latestQuote && extraCount === 0
          ? {
            price: latestQuote.unitPrice.toString(),
            validUntil:
              (latestQuote as any).validUntil instanceof Date
                ? (latestQuote as any).validUntil.toISOString()
                : ((latestQuote as any).validUntil ?? null),
          }
          : null,
      hasSubmittedQuote: Boolean(latestQuote),
      source: "ENQUIRY",
    };
  });

  return [...rfqCards, ...enquiryCards];
}

export type RfqQuoteLineInput = { lineItemId: string; unitPrice: string };

type RfqQuoteExtrasInput = {
  freightCharges?: string | number | null;
  loadingCharges?: string | number | null;
  unloadingCharges?: string | number | null;
  otherCharges?: string | number | null;
  dispatchDate?: string | null;
};

export async function createSupplierQuote(
  rfqId: string,
  input: {
    price: string;
    validUntil?: string;
    notes?: string;
    lineQuotes?: RfqQuoteLineInput[];
  } & RfqQuoteExtrasInput,
  email: string
) {
  await ensurePricingSchema();
  const { user, supplierProfile } = await ensureSupplierContext(email);
  assertSupplierApproved(user.kycStatus, "submit quotations or respond to RFQs");

  // Supplier RFQ Price Revision & GST-Inclusive Order Value: when the
  // caller submits `lineQuotes`, this is a real enquiry (OrderItem-backed)
  // RFQ quotation, not the legacy QuickRequest `Quote` flow below.
  if (Array.isArray(input.lineQuotes) && input.lineQuotes.length > 0) {
    return createEnquiryLineQuotesForSupplier(
      rfqId,
      input.lineQuotes,
      supplierProfile.id,
      {
        freightCharges: input.freightCharges,
        loadingCharges: input.loadingCharges,
        unloadingCharges: input.unloadingCharges,
        otherCharges: input.otherCharges,
        dispatchDate: input.dispatchDate,
      },
      supplierProfile.region ?? null
    );
  }

  const rfq = await prisma.quickRequest.findUnique({ where: { id: rfqId } });
  if (!rfq) return null;

  return prisma.quote.create({
    data: {
      supplierId: supplierProfile.id,
      rfqId,
      price: Number(input.price),
      validUntil: input.validUntil ? new Date(input.validUntil) : null,
      notes: input.notes?.trim() || null,
    },
  });
}

// Supplier RFQ Price Revision & GST-Inclusive Order Value (spec §11): the
// server-side authority for the supplier portal's own RFQ quotation
// submission. Mirrors apps/api's RfqsService.createEnquiryLineQuotes
// (same validation/GST-calculation rules, same SupplierQuote persistence
// shape) since apps/supplier's Next.js API routes have direct Prisma
// access and don't proxy through apps/api for this flow.
async function createEnquiryLineQuotesForSupplier(
  enquiryId: string,
  lineQuotes: RfqQuoteLineInput[],
  supplierId: string,
  extras?: RfqQuoteExtrasInput,
  supplierRegion?: string | null
) {
  const freightCharges = parseOptionalQuoteCharge(extras?.freightCharges, "Freight charges");
  const loadingCharges = parseOptionalQuoteCharge(extras?.loadingCharges, "Loading charges");
  const unloadingCharges = parseOptionalQuoteCharge(extras?.unloadingCharges, "Unloading charges");
  const otherCharges = parseOptionalQuoteCharge(extras?.otherCharges, "Other charges");
  const dispatchDate = parseOptionalDispatchDate(extras?.dispatchDate);
  const chargesGst = calculateQuoteChargesGst({
    freightCharges,
    loadingCharges,
    unloadingCharges,
    otherCharges,
  });

  const enquiry = await prisma.order.findUnique({
    where: { id: enquiryId },
    // Admin-Configurable Product Markup: `product` (for categoryId) is now
    // required to resolve the applicable PRODUCT->CATEGORY->GLOBAL markup
    // for each submitted line — see resolvedLines below. `items` (ALL order
    // items, not just the ones being quoted here) is also needed so
    // Order.totalAmount can be correctly resynced from the FULL set of
    // lines after this submission, not just the submitted subset.
    include: {
      purchaseOrders: { select: { id: true } },
      items: {
        include: {
          candidates: { select: { supplierId: true, listingId: true } },
          product: { select: { id: true, supplierId: true, categoryId: true, canonicalProductId: true } },
        },
      },
    },
  });

  if (!enquiry) {
    throw new Error("Enquiry not found");
  }

  // Reject submissions against an RFQ that is no longer open/quotable
  if (
    enquiry.status === "CANCELLED" ||
    enquiry.paymentStatus === "PAID" ||
    (enquiry.purchaseOrders && enquiry.purchaseOrders.length > 0)
  ) {
    throw new Error("This RFQ is no longer available for quotation.");
  }

  const itemsById = new Map(enquiry.items.map((item: any) => [item.id, item]));

  const resolvedLines = await Promise.all(
    lineQuotes.map(async (lineQuote) => {
      const item = itemsById.get(lineQuote.lineItemId);
      if (!item) {
        throw new Error(`Line item ${lineQuote.lineItemId} not found for enquiry`);
      }

      // Authorization: active supplier or eligible candidate supplier may submit quotation
      const isAssigned = (item as any).supplierId === supplierId;
      const isCandidate = Array.isArray((item as any).candidates) && (item as any).candidates.some((c: any) => c.supplierId === supplierId);
      if (!isAssigned && !isCandidate) {
        throw new Error(`You are not authorized to quote line item ${lineQuote.lineItemId}.`);
      }

      const supplierUnitPrice = parseQuotedPrice(lineQuote.unitPrice);
      if (supplierUnitPrice === null) {
        throw new Error(`Invalid quoted price for line item ${lineQuote.lineItemId} — price must be a non-negative number.`);
      }

      // Quantity is always the RFQ's own OrderItem quantity — never
      // client-supplied.
      const quantity = (item as any).quantity;
      const taxRatePercent = (item as any).taxRatePercent;
      const gstRatePercent = taxRatePercent !== null && taxRatePercent !== undefined ? Number(taxRatePercent) : null;

      // Admin-Configurable Product Markup — the SupplierQuote record itself
      // (gst.unitPrice below) remains the supplier's OWN original
      // quotation, unmarked-up, exactly as before this fix. Buyer-facing
      // pricing is a SEPARATE figure derived from it (see buyerUnitPrice
      // resolution below) and is never written back onto SupplierQuote's
      // own `unitPrice` field.
      const gst = calculateLineGst({ quantity, unitPrice: supplierUnitPrice, gstRatePercent });

      // Resolve the buyer-facing markup from this ORIGINAL supplier price —
      // never from an already-marked-up value — mirroring
      // BestPriceSelectionService.selectAndFinalizeIfEligible's identical
      // resolution for the multi-supplier RFQ flow. Fails safe to 0% markup
      // (never blocks quote submission) when no markup configuration is
      // enabled at any tier, exactly like every other pricing call site.
      const markup = await resolveMarkupForProduct(prisma as any, {
        productId: (item as any).productId,
        categoryId: (item as any).product?.categoryId,
        supplierUnitPrice,
      }).catch(() => null);

      const resolved = markup ?? { supplierUnitPrice, buyerUnitPrice: supplierUnitPrice, markupPercent: 0, markupAmount: 0 };

      return { lineItemId: lineQuote.lineItemId, gst, resolved, item };
    })
  );

  const { rows: created, syncedListings } = await prisma.$transaction(async (tx) => {
    const rows: Array<{ id: string; unitPrice: any }> = [];
    const synced: SyncSupplierListingPriceResult[] = [];
    for (const { lineItemId, gst, resolved, item } of resolvedLines) {
      const row = await tx.supplierQuote.create({
        data: {
          enquiryId,
          supplierId,
          lineItemId,
          // Unchanged: the supplier's own original quotation — never the
          // marked-up buyer price.
          unitPrice: gst.unitPrice,
          currency: "INR",
          quantity: gst.quantity,
          gstRatePercent: gst.gstRatePercent,
          lineSubtotal: gst.lineSubtotal,
          gstAmount: gst.gstAmount,
          lineTotal: gst.lineTotal,
          // Admin-Configurable Product Markup — buyer-facing traceability
          // mirror, exactly like BestPriceSelectionService's own
          // SupplierQuote.updateMany for the multi-supplier RFQ flow.
          buyerUnitPrice: resolved.buyerUnitPrice,
          markupPercent: resolved.markupPercent,
          markupAmount: resolved.markupAmount,
          freightCharges,
          loadingCharges,
          unloadingCharges,
          otherCharges,
          dispatchDate,
          status: "PENDING_ADMIN_REVIEW",
        },
      });
      rows.push({ id: row.id, unitPrice: row.unitPrice });

      if ((item as any).supplierId === supplierId) {
        await tx.orderItem.update({
          where: { id: lineItemId },
          data: {
            unitPrice: resolved.buyerUnitPrice,
            supplierUnitPrice: resolved.supplierUnitPrice,
            markupPercent: resolved.markupPercent,
            markupAmount: resolved.markupAmount,
            taxAmount: calculateLineGst({
              quantity: gst.quantity,
              unitPrice: resolved.buyerUnitPrice,
              gstRatePercent: gst.gstRatePercent,
            }).gstAmount,
          },
        });
      }

      if (typeof syncSupplierListingPriceFromQuote === "function") {
        const syncResult = await syncSupplierListingPriceFromQuote(tx as any, {
          supplierId,
          quotedUnitPrice: resolved.supplierUnitPrice,
          quantity: gst.quantity,
          item: item as any,
        });
        if (syncResult.updated) {
          synced.push(syncResult);
        }
      }
    }

    const refreshedItems = await tx.orderItem.findMany({
      where: { orderId: enquiryId },
      select: { unitPrice: true, quantity: true, taxAmount: true, supplierId: true },
    });
    const totalAmount = roundCurrency(
      refreshedItems.reduce((sum, i) => sum + Number(i.unitPrice) * i.quantity, 0)
    );
    const itemsTaxAmount = roundCurrency(
      refreshedItems.reduce((sum, i) => sum + Number(i.taxAmount ?? 0), 0)
    );
    const allOwnedBySupplier =
      refreshedItems.length > 0 && refreshedItems.every((i) => i.supplierId === supplierId);

    const orderUpdateData: Record<string, any> = { totalAmount };
    if (allOwnedBySupplier) {
      const totalTax = roundCurrency(itemsTaxAmount + chargesGst.chargesGstAmount);
      orderUpdateData.freightCharges = chargesGst.freightCharges;
      orderUpdateData.loadingCharges = chargesGst.loadingCharges;
      orderUpdateData.unloadingCharges = chargesGst.unloadingCharges;
      orderUpdateData.otherCharges = chargesGst.otherCharges;
      orderUpdateData.dispatchDate = dispatchDate;
      orderUpdateData.taxAmount = totalTax;
      orderUpdateData.finalPayableAmount = roundCurrency(
        totalAmount + chargesGst.chargesSubtotal + totalTax
      );
    }

    await tx.order.update({
      where: { id: enquiryId },
      data: orderUpdateData,
    });

    return { rows, syncedListings: synced };
  });

  if (syncedListings.length > 0) {
    const productIds = Array.from(
      new Set(
        syncedListings
          .map((entry) => entry.productId)
          .filter((id): id is string => typeof id === "string" && id.length > 0)
      )
    );

    if (productIds.length > 0) {
      void notifyBuyerCatalogueUpdated({
        tags: ["catalog-listings", ...productIds.map((id) => `product-${id}`)],
        paths: ["/products", ...productIds.map((id) => `/products/${id}`)],
      });
    }

    for (const entry of syncedListings) {
      if (entry.basePriceUpdated && entry.newBasePrice != null && entry.productId) {
        void recordPriceSnapshot({
          productId: entry.productId,
          supplierId: entry.supplierId ?? supplierId,
          canonicalProductId: entry.canonicalProductId ?? null,
          price: entry.newBasePrice,
          unit: entry.unit,
          region: supplierRegion ?? null,
        }).catch(() => {});
      }
    }
  }

  const latest = created[created.length - 1];
  return { id: latest?.id ?? enquiryId, rfqId: enquiryId, price: latest?.unitPrice?.toString() ?? "0" };
}

export type SupplierRecentFeedbackItem = {
  id: string;
  source: "BUYER" | "ADMIN";
  overallScore: number;
  deliveryRating: number;
  qualityRating: number;
  serviceConvenienceRating: number | null;
  tags: string[];
  comment: string | null;
  createdAt: string;
};

export type SupplierRatingsSummaryData = {
  consolidatedRating: ConsolidatedSupplierRating;
  recentFeedback: SupplierRecentFeedbackItem[];
};

export async function getSupplierRatingsSummaryData(email: string): Promise<SupplierRatingsSummaryData> {
  const { supplierProfile } = await ensureSupplierContext(email);

  const [consolidatedRating, adminReviews, buyerRatings] = await Promise.all([
    getConsolidatedSupplierRating(prisma as any, supplierProfile.id),
    prisma.adminSupplierReview.findMany({
      where: { supplierId: supplierProfile.id },
      select: {
        id: true,
        deliveryServiceRating: true,
        productQualityRating: true,
        serviceConvenienceRating: true,
        overallScore: true,
        tags: true,
        comment: true,
        createdAt: true,
      },
      orderBy: { createdAt: "desc" },
      take: 5,
    }),
    prisma.supplierRating.findMany({
      where: { supplierId: supplierProfile.id },
      select: {
        id: true,
        deliveryRating: true,
        qualityRating: true,
        comment: true,
        createdAt: true,
      },
      orderBy: { createdAt: "desc" },
      take: 5,
    }),
  ]);

  const recentFeedback: SupplierRecentFeedbackItem[] = [
    ...adminReviews.map((review) => ({
      id: `admin-${review.id}`,
      source: "ADMIN" as const,
      overallScore: Number(review.overallScore),
      deliveryRating: review.deliveryServiceRating,
      qualityRating: review.productQualityRating,
      serviceConvenienceRating: review.serviceConvenienceRating,
      tags: Array.isArray(review.tags) ? review.tags : [],
      comment: review.comment,
      createdAt: review.createdAt.toISOString(),
    })),
    ...buyerRatings.map((rating) => ({
      id: `buyer-${rating.id}`,
      source: "BUYER" as const,
      overallScore: Number(((rating.deliveryRating + rating.qualityRating) / 2).toFixed(1)),
      deliveryRating: rating.deliveryRating,
      qualityRating: rating.qualityRating,
      serviceConvenienceRating: null,
      tags: [],
      comment: rating.comment,
      createdAt: rating.createdAt.toISOString(),
    })),
  ]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 6);

  return { consolidatedRating, recentFeedback };
}

export async function getAvailableServiceDistricts() {
  return prisma.pricingDistrict
    .findMany({
      select: { id: true, code: true, name: true, state: { select: { name: true } } },
      orderBy: { name: "asc" },
    })
    .then((rows) =>
      rows.map((r) => ({ id: r.id, code: r.code, name: r.name, stateName: r.state.name }))
    )
    .catch(() => []);
}

export async function getSupplierProfileData(email: string) {
  const { user, supplierProfile } = await ensureSupplierContext(email);

  const [docs, profileDetails, availableDistricts] = await Promise.all([
    prisma.kycDocument.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
    }),
    prisma.supplierProfile
      .findUnique({
        where: { id: supplierProfile.id },
        select: {
          dispatchDistrictId: true,
          dispatchPincode: true,
          serviceAreaMode: true,
          serviceRadiusKm: true,
          defaultFreightPerKmPerMt: true,
          servesAllDistricts: true,
          serviceAreas: {
            where: { isActive: true },
            select: {
              districtId: true,
              freightPerKmPerMt: true,
              estimatedDeliveryDays: true,
            },
            orderBy: { district: { name: "asc" } },
          },
        },
      })
      .catch(() => null),
    getAvailableServiceDistricts(),
  ]);

  return {
    profile: {
      companyName: supplierProfile.companyName,
      contactName: user.name ?? "",
      email: user.email ?? "",
      phone: user.phone ?? "",
      whatsappNumber: user.whatsappNumber ?? "",
      bisLicenceNo: supplierProfile.bisLicenceNo ?? "",
      region: supplierProfile.region ?? "",
      dispatchDistrictId: profileDetails?.dispatchDistrictId ?? "",
      dispatchPincode: profileDetails?.dispatchPincode ?? "",
      serviceAreaMode: (profileDetails?.serviceAreaMode ?? "") as
        | "STRICT_AREAS"
        | "RADIUS_AROUND_ORIGIN"
        | "",
      serviceRadiusKm:
        profileDetails?.serviceRadiusKm != null ? String(profileDetails.serviceRadiusKm) : "",
      defaultFreightPerKmPerMt:
        profileDetails?.defaultFreightPerKmPerMt != null
          ? String(profileDetails.defaultFreightPerKmPerMt)
          : "",
      servesAllDistricts: Boolean(profileDetails?.servesAllDistricts),
      serviceAreas: (profileDetails?.serviceAreas ?? []).map((a) => ({
        districtId: a.districtId,
        freightPerKmPerMt: a.freightPerKmPerMt != null ? String(a.freightPerKmPerMt) : "",
        estimatedDeliveryDays:
          a.estimatedDeliveryDays != null ? String(a.estimatedDeliveryDays) : "",
      })),
    },
    availableDistricts,
    kycItems: docs.map((doc: any) => ({
      doc: humanizeToken(doc.type),
      status: doc.verified ? "Verified" : "Pending",
    })),
  };
}

export class SupplierProfileValidationError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "SupplierProfileValidationError";
    this.statusCode = statusCode;
  }
}

function isSyntheticPlaceholderEmail(email: string): boolean {
  const lower = email.trim().toLowerCase();
  return lower.endsWith("@supplier.phone.buildohub.in") || lower.endsWith("@phone.buildohub.in");
}

export async function updateSupplierProfile(
  input: {
    companyName: string;
    contactName: string;
    email: string;
    phone: string;
    whatsappNumber: string;
    bisLicenceNo: string;
    region: string;
    dispatchDistrictId?: string;
    dispatchPincode?: string;
    serviceAreaMode?: "STRICT_AREAS" | "RADIUS_AROUND_ORIGIN" | "";
    serviceRadiusKm?: string | number | null;
    defaultFreightPerKmPerMt?: string | number | null;
    servesAllDistricts?: boolean;
    serviceAreas?: Array<{
      districtId: string;
      freightPerKmPerMt?: string | number | null;
      estimatedDeliveryDays?: string | number | null;
    }>;
  },
  callerEmail: string
) {
  const { user, supplierProfile } = await ensureSupplierContext(callerEmail);

  const normalizedInputEmail = input.email.trim().toLowerCase();
  if (!normalizedInputEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedInputEmail)) {
    throw new SupplierProfileValidationError("Please enter a valid email address.", 400);
  }

  const hasServiceAreaPayload =
    input.serviceAreas !== undefined ||
    input.dispatchDistrictId !== undefined ||
    input.serviceAreaMode !== undefined;

  let resolvedDispatchDistrictId: string | null | undefined;
  let resolvedMode: "STRICT_AREAS" | "RADIUS_AROUND_ORIGIN" | null | undefined;
  let resolvedRadiusKm: number | null | undefined;
  let resolvedDefaultFreight: number | null | undefined;
  let normalizedAreas:
    | Array<{
        districtId: string;
        freightPerKmPerMt: number | null;
        estimatedDeliveryDays: number | null;
      }>
    | undefined;
  let syncedRegion: string | undefined;

  if (hasServiceAreaPayload) {
    const dispatchId = (input.dispatchDistrictId ?? "").trim();
    if (!dispatchId) {
      throw new SupplierProfileValidationError("Please select your primary dispatch district.", 400);
    }

    const mode = input.serviceAreaMode;
    if (mode !== "STRICT_AREAS" && mode !== "RADIUS_AROUND_ORIGIN") {
      throw new SupplierProfileValidationError(
        "Please confirm whether you strictly serve only the selected areas or within a distance radius.",
        400
      );
    }

    let radius: number | null = null;
    if (mode === "RADIUS_AROUND_ORIGIN") {
      const parsedRadius = Number(input.serviceRadiusKm);
      if (!Number.isFinite(parsedRadius) || parsedRadius <= 0 || parsedRadius > 2000) {
        throw new SupplierProfileValidationError(
          "Please enter a valid service radius between 1 and 2000 km.",
          400
        );
      }
      radius = Math.round(parsedRadius);
    }

    const rawAreas = Array.isArray(input.serviceAreas) ? input.serviceAreas : [];
    const seen = new Set<string>();
    normalizedAreas = [];
    for (const area of rawAreas) {
      const distId = String(area?.districtId ?? "").trim();
      if (!distId || seen.has(distId)) continue;
      seen.add(distId);

      const rawRate = area.freightPerKmPerMt;
      let rate: number | null = null;
      if (rawRate !== null && rawRate !== undefined && String(rawRate).trim() !== "") {
        const parsedRate = Number(rawRate);
        if (!Number.isFinite(parsedRate) || parsedRate < 0) {
          throw new SupplierProfileValidationError("Transport rate (₹/km per MT) must be non-negative.", 400);
        }
        rate = parsedRate;
      }

      const rawDays = area.estimatedDeliveryDays;
      let days: number | null = null;
      if (rawDays !== null && rawDays !== undefined && String(rawDays).trim() !== "") {
        const parsedDays = Number(rawDays);
        if (!Number.isFinite(parsedDays) || parsedDays < 0 || parsedDays > 90) {
          throw new SupplierProfileValidationError("Lead time days must be between 0 and 90.", 400);
        }
        days = Math.round(parsedDays);
      }

      normalizedAreas.push({ districtId: distId, freightPerKmPerMt: rate, estimatedDeliveryDays: days });
    }

    if (normalizedAreas.length === 0) {
      throw new SupplierProfileValidationError("Please select at least one serviceable area.", 400);
    }

    const rawDefaultRate = input.defaultFreightPerKmPerMt;
    resolvedDefaultFreight = null;
    if (rawDefaultRate !== null && rawDefaultRate !== undefined && String(rawDefaultRate).trim() !== "") {
      const parsedDefault = Number(rawDefaultRate);
      if (!Number.isFinite(parsedDefault) || parsedDefault < 0) {
        throw new SupplierProfileValidationError(
          "Default transport rate (₹/km per MT) must be non-negative.",
          400
        );
      }
      resolvedDefaultFreight = parsedDefault;
    }

    const lookupIds = Array.from(new Set([dispatchId, ...normalizedAreas.map((a) => a.districtId)]));
    const validDistricts = await prisma.pricingDistrict.findMany({
      where: { id: { in: lookupIds } },
      select: { id: true, name: true },
    });
    const validMap = new Map(validDistricts.map((d) => [d.id, d.name]));
    if (!validMap.has(dispatchId)) {
      throw new SupplierProfileValidationError("Selected dispatch district is invalid.", 400);
    }
    normalizedAreas = normalizedAreas.filter((a) => validMap.has(a.districtId));
    if (normalizedAreas.length === 0) {
      throw new SupplierProfileValidationError("Please select at least one valid serviceable area.", 400);
    }

    resolvedDispatchDistrictId = dispatchId;
    resolvedMode = mode;
    resolvedRadiusKm = radius;
    syncedRegion = normalizedAreas.map((a) => validMap.get(a.districtId)!).join(", ");
  }

  // Normalize phone numbers to E.164 format
  const normalizePhone = (phone: string | null | undefined): string | null => {
    if (!phone?.trim()) return null;
    try {
      const parsed = parsePhoneNumber(phone.trim(), "IN");
      return parsed?.isValid() ? parsed.format("E.164") : phone.trim();
    } catch {
      return phone.trim();
    }
  };

  const nextPhone = normalizePhone(input.phone);
  const nextWhatsapp = normalizePhone(input.whatsappNumber);
  const targetWhatsappIdentity = nextWhatsapp || nextPhone;

  const existingEmailOwner = await prisma.user.findFirst({
    where: {
      email: { equals: normalizedInputEmail, mode: "insensitive" },
      id: { not: user.id },
    },
    select: { id: true },
  });
  if (existingEmailOwner) {
    throw new SupplierProfileValidationError("This email address is already in use by another account.", 409);
  }

  if (!isSyntheticPlaceholderEmail(normalizedInputEmail)) {
    const existingEmailIdentity = await prisma.authIdentity.findUnique({
      where: {
        provider_providerIdentifier_role: {
          provider: "EMAIL",
          providerIdentifier: normalizedInputEmail,
          role: "SUPPLIER",
        },
      },
      select: { userId: true },
    });
    if (existingEmailIdentity && existingEmailIdentity.userId !== user.id) {
      throw new SupplierProfileValidationError("This email address is already linked to another supplier account.", 409);
    }
  }

  if (targetWhatsappIdentity) {
    const existingWhatsappIdentity = await prisma.authIdentity.findUnique({
      where: {
        provider_providerIdentifier_role: {
          provider: "WHATSAPP",
          providerIdentifier: targetWhatsappIdentity,
          role: "SUPPLIER",
        },
      },
      select: { userId: true },
    });
    if (existingWhatsappIdentity && existingWhatsappIdentity.userId !== user.id) {
      throw new SupplierProfileValidationError("This WhatsApp number is already linked to another supplier account.", 409);
    }
  }

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: {
        name: input.contactName.trim() || null,
        email: normalizedInputEmail,
        phone: nextPhone,
        whatsappNumber: nextWhatsapp,
      },
    });

    await tx.supplierProfile.update({
      where: { id: supplierProfile.id },
      data: {
        companyName: input.companyName.trim() || supplierProfile.companyName,
        bisLicenceNo: input.bisLicenceNo.trim() || null,
        region: syncedRegion ?? (input.region.trim() || null),
        ...(hasServiceAreaPayload
          ? {
              dispatchDistrictId: resolvedDispatchDistrictId,
              dispatchPincode: (input.dispatchPincode ?? "").trim() || null,
              serviceAreaMode: resolvedMode,
              serviceRadiusKm: resolvedRadiusKm,
              defaultFreightPerKmPerMt: resolvedDefaultFreight,
              servesAllDistricts: Boolean(input.servesAllDistricts),
            }
          : {}),
      },
    });

    if (hasServiceAreaPayload && normalizedAreas) {
      await tx.supplierServiceArea.deleteMany({ where: { supplierId: supplierProfile.id } });
      await tx.supplierServiceArea.createMany({
        data: normalizedAreas.map((a) => ({
          supplierId: supplierProfile.id,
          districtId: a.districtId,
          freightPerKmPerMt: a.freightPerKmPerMt,
          estimatedDeliveryDays: a.estimatedDeliveryDays,
          isActive: true,
        })),
      });
    }

    if (!isSyntheticPlaceholderEmail(normalizedInputEmail)) {
      await tx.authIdentity.deleteMany({
        where: {
          userId: user.id,
          provider: "EMAIL",
          role: "SUPPLIER",
          providerIdentifier: { not: normalizedInputEmail },
        },
      });
      const currentEmailIdentity = await tx.authIdentity.findUnique({
        where: {
          provider_providerIdentifier_role: {
            provider: "EMAIL",
            providerIdentifier: normalizedInputEmail,
            role: "SUPPLIER",
          },
        },
        select: { id: true },
      });
      if (!currentEmailIdentity) {
        await tx.authIdentity.create({
          data: {
            userId: user.id,
            provider: "EMAIL",
            providerIdentifier: normalizedInputEmail,
            role: "SUPPLIER",
          },
        });
      }
    }

    if (targetWhatsappIdentity) {
      await tx.authIdentity.deleteMany({
        where: {
          userId: user.id,
          provider: "WHATSAPP",
          role: "SUPPLIER",
          providerIdentifier: { not: targetWhatsappIdentity },
        },
      });
      const currentWhatsappIdentity = await tx.authIdentity.findUnique({
        where: {
          provider_providerIdentifier_role: {
            provider: "WHATSAPP",
            providerIdentifier: targetWhatsappIdentity,
            role: "SUPPLIER",
          },
        },
        select: { id: true },
      });
      if (!currentWhatsappIdentity) {
        await tx.authIdentity.create({
          data: {
            userId: user.id,
            provider: "WHATSAPP",
            providerIdentifier: targetWhatsappIdentity,
            role: "SUPPLIER",
          },
        });
      }
    }
  });

  return getSupplierProfileData(normalizedInputEmail);
}

const KYC_DOC_META: Array<{ type: KycDocType; label: string; required: boolean }> = [
  { type: "GST_CERT", label: "GST Certificate", required: true },
  { type: "TRADE_LICENCE", label: "Trade Licence", required: true },
  { type: "BIS_CERT", label: "BIS Certificate", required: false },
  { type: "AADHAAR", label: "Aadhaar / ID Proof", required: true },
];

export async function getKycOnboardingData(email: string) {
  const { user, supplierProfile } = await ensureSupplierContext(email);

  const [docs, profileDetails, availableDistricts] = await Promise.all([
    prisma.kycDocument.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
    }),
    prisma.supplierProfile
      .findUnique({
        where: { id: supplierProfile.id },
        select: {
          dispatchDistrictId: true,
          dispatchPincode: true,
          serviceAreaMode: true,
          serviceRadiusKm: true,
          defaultFreightPerKmPerMt: true,
          servesAllDistricts: true,
          serviceAreas: {
            where: { isActive: true },
            select: {
              districtId: true,
              freightPerKmPerMt: true,
              estimatedDeliveryDays: true,
            },
            orderBy: { district: { name: "asc" } },
          },
        },
      })
      .catch(() => null),
    getAvailableServiceDistricts(),
  ]);

  const docMap = new Map(docs.map((doc) => [doc.type as KycDocType, doc]));

  return {
    companyName: supplierProfile.companyName,
    contactName: user.name ?? "",
    phone: user.phone ?? "",
    whatsappNumber: user.whatsappNumber ?? "",
    bisLicenceNo: supplierProfile.bisLicenceNo ?? "",
    dispatchDistrictId: profileDetails?.dispatchDistrictId ?? "",
    dispatchPincode: profileDetails?.dispatchPincode ?? "",
    serviceAreaMode: (profileDetails?.serviceAreaMode ?? "") as
      | "STRICT_AREAS"
      | "RADIUS_AROUND_ORIGIN"
      | "",
    serviceRadiusKm:
      profileDetails?.serviceRadiusKm != null ? String(profileDetails.serviceRadiusKm) : "",
    defaultFreightPerKmPerMt:
      profileDetails?.defaultFreightPerKmPerMt != null
        ? String(profileDetails.defaultFreightPerKmPerMt)
        : "",
    servesAllDistricts: Boolean(profileDetails?.servesAllDistricts),
    serviceAreas: (profileDetails?.serviceAreas ?? []).map((a) => ({
      districtId: a.districtId,
      freightPerKmPerMt: a.freightPerKmPerMt != null ? String(a.freightPerKmPerMt) : "",
      estimatedDeliveryDays:
        a.estimatedDeliveryDays != null ? String(a.estimatedDeliveryDays) : "",
    })),
    availableDistricts,
    kycStatus: user.kycStatus,
    docs: KYC_DOC_META.map((meta) => {
      const doc = docMap.get(meta.type);
      return {
        type: meta.type,
        label: meta.label,
        required: meta.required,
        verified: doc?.verified ?? false,
        fileUrl: doc?.fileUrl ?? null,
        submittedAt: doc?.createdAt ? doc.createdAt.toISOString() : null,
      } satisfies KycDocStatus;
    }),
  };
}

export async function upsertKycDocument(email: string, type: KycDocType, fileUrl: string) {
  const { user } = await ensureSupplierContext(email);

  const existing = await prisma.kycDocument.findFirst({ where: { userId: user.id, type } });

  if (existing) {
    await prisma.kycDocument.update({
      where: { id: existing.id },
      data: {
        fileUrl,
        verified: false,
      },
    });
    return;
  }

  await prisma.kycDocument.create({
    data: {
      userId: user.id,
      type,
      fileUrl,
      verified: false,
    },
  });
}

export async function submitOnboardingForReview(email: string) {
  const { user, supplierProfile } = await ensureSupplierContext(email);

  const coverage = await prisma.supplierProfile.findUnique({
    where: { id: supplierProfile.id },
    select: {
      dispatchDistrictId: true,
      serviceAreaMode: true,
      serviceRadiusKm: true,
      _count: { select: { serviceAreas: { where: { isActive: true } } } },
    },
  });

  if (
    !coverage?.dispatchDistrictId ||
    !coverage.serviceAreaMode ||
    coverage._count.serviceAreas === 0 ||
    (coverage.serviceAreaMode === "RADIUS_AROUND_ORIGIN" &&
      (!coverage.serviceRadiusKm || coverage.serviceRadiusKm <= 0))
  ) {
    throw new SupplierProfileValidationError(
      "Please complete your dispatch district, service coverage confirmation, and at least one serviceable area before submitting for review.",
      400
    );
  }

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: { kycStatus: "PENDING" },
    });

    if (shouldDeactivateProductsForKycStatus("PENDING")) {
      await tx.product.updateMany({
        where: { supplier: { userId: user.id }, isActive: true },
        data: { isActive: false },
      });
    }
  });
}

// ─────────────────────────────────────────────
// Order Aggregation ("Group & Save") — Supplier
// ─────────────────────────────────────────────

async function callAggregationBackend<T>(path: string, email: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const { user, supplierProfile } = await ensureSupplierContext(email);

  const response = await fetch(`${getBackendApiUrl()}${path}`, {
    method: options.method ?? "GET",
    headers: {
      "Content-Type": "application/json",
      ...getSupplierServiceHeaders({
        id: user.id,
        email: user.email ?? email,
        name: user.name ?? supplierProfile.companyName,
        role: "SUPPLIER",
      }),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
    cache: "no-store",
  });

  if (!response.ok) {
    const errorBody = await response.json().catch(() => ({}));
    throw new Error(errorBody.message || `Aggregation API error: ${response.status}`);
  }

  return response.json() as Promise<T>;
}

export type AggregationPriceTierInput = { minQty: string; unitPrice: string };

/**
 * Updates a listing's Order Aggregation ("Group & Save") configuration directly via Prisma.
 *
 * Note: unlike the other aggregation endpoints below (pools listing / force-lock), this does
 * NOT proxy to the standalone NestJS API via `callAggregationBackend` — the supplier Next.js
 * app already has direct database access (see `updateSupplierListing` above), and the NestJS
 * backend is not always deployed/reachable in every environment (its URL defaults to
 * `http://localhost:4000/api` via `BACKEND_API_URL`), which caused this endpoint to fail with
 * a 500 in production when that backend wasn't configured/available.
 */
export async function updateListingAggregationSettings(
  listingId: string,
  input: { aggregationEnabled: boolean; priceTiers?: AggregationPriceTierInput[]; defaultWindowDays?: string },
  email: string
) {
  const { user, supplierProfile } = await ensureSupplierContext(email);
  assertSupplierApproved(user.kycStatus, "update listing aggregation settings");

  const listing = await prisma.product.findFirst({
    where: { id: listingId, supplierId: supplierProfile.id },
  });

  if (!listing) {
    throw new Error("Listing not found");
  }

  const priceTiers = (input.priceTiers ?? [])
    .filter((tier) => tier.minQty !== "" && tier.unitPrice !== "")
    .map((tier) => {
      const minQty = parsePositiveQuantity(tier.minQty, "Group pricing tier minimum quantity");
      const unitPrice = Number(tier.unitPrice);
      if (!Number.isFinite(unitPrice) || unitPrice < 0) {
        throw new Error("Group pricing tier unit price must be a non-negative number");
      }
      return { minQty, unitPrice };
    })
    .sort((a, b) => a.minQty - b.minQty);

  if (input.aggregationEnabled && priceTiers.length === 0) {
    throw new Error("Add at least one group-pricing tier or disable Group Pricing.");
  }

  const defaultWindowDays = input.defaultWindowDays
    ? parsePositiveInt(input.defaultWindowDays, "Aggregation window (days)")
    : undefined;

  const product = await prisma.product.update({
    where: { id: listingId },
    data: {
      aggregationEnabled: input.aggregationEnabled,
      aggregationPriceTiers: input.aggregationEnabled ? (priceTiers as any) : undefined,
      aggregationWindowDays: defaultWindowDays,
    },
  });

  void notifyBuyerCatalogueUpdated({
    tags: ["catalog-listings", `product-${product.id}`],
    paths: ["/products", `/products/${product.id}`],
  });

  return {
    id: product.id,
    aggregationEnabled: product.aggregationEnabled,
    aggregationPriceTiers: product.aggregationPriceTiers,
    aggregationWindowDays: product.aggregationWindowDays,
    aggregationZoneRules: product.aggregationZoneRules,
  };
}


export type SupplierAggregationPool = {
  id: string;
  supplierId: string;
  productId: string;
  productName: string;
  zoneKey: string;
  status: "OPEN" | "LOCKED" | "FULFILLING" | "CLOSED" | "CANCELLED";
  currentQuantity: number;
  priceTiers: { minQty: number; unitPrice: number }[];
  lockedUnitPrice: number | null;
  currentUnitPrice: number;
  nextTier: { minQty: number; unitPrice: number } | null;
  participantCount: number;
  projectedRevenueAtCurrentTier: number;
  projectedRevenueAtMaxTier: number;
  deliveryWindowStart: string;
  deliveryWindowEnd: string;
  windowCloseAt: string;
  lockedAt: string | null;
};

export async function getSupplierAggregationPools(email: string): Promise<SupplierAggregationPool[]> {
  try {
    return await callAggregationBackend<SupplierAggregationPool[]>("/supplier/aggregation/pools", email);
  } catch {
    return [];
  }
}

export async function forceLockAggregationPool(poolId: string, email: string) {
  const { user } = await ensureSupplierContext(email);
  assertSupplierApproved(user.kycStatus, "lock aggregation pools");
  return callAggregationBackend(`/supplier/aggregation/pools/${poolId}/force-lock`, email, { method: "POST" });
}

