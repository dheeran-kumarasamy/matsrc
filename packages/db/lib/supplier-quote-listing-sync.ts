// Shared supplier quotation -> product listing & tier price synchronization.
//
// When a supplier submits a quotation (via Supplier Portal or NestJS/WhatsApp
// RfqsService) whose unitPrice differs from that supplier's listed price for
// the quoted product & quantity:
//   - If the product has PricingTier rows, ONLY the applicable tier for the
//     quoted quantity is updated to the quoted price; all other tiers remain
//     completely untouched.
//   - Product.basePrice is updated only when the product has no pricing tiers,
//     has a single tier, or the applicable tier is the first (base) tier.
//   - Always scopes the lookup & update strictly to the quoting supplier's own
//     Product listing (`supplierId`), never touching another supplier's listing
//     in a multi-supplier canonical group.

export type QuoteListingSyncTier = {
  id: string;
  minQty: number;
  maxQty: number;
  tierPrice: unknown;
};

export type QuoteListingSyncItem = {
  productId?: string | null;
  supplierId?: string | null;
  resolvedListingId?: string | null;
  canonicalProductId?: string | null;
  product?: {
    id?: string | null;
    supplierId?: string | null;
    canonicalProductId?: string | null;
  } | null;
  candidates?: Array<{
    supplierId: string;
    listingId?: string | null;
  }> | null;
};

export type SyncSupplierListingPriceResult = {
  updated: boolean;
  productId?: string;
  supplierId?: string;
  canonicalProductId?: string | null;
  unit?: string;
  updatedTierId?: string | null;
  previousBasePrice?: number;
  newBasePrice?: number | null;
  basePriceUpdated?: boolean;
};

function roundPrice2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Selects the single PricingTier matching `quantity`, mirroring
 * `effectiveTierForQuantity` in the web/supplier resolution engines.
 */
export function findApplicablePricingTier<
  T extends { minQty: number; maxQty: number }
>(tiers: T[], quantity: number): T | null {
  if (!Array.isArray(tiers) || tiers.length === 0) {
    return null;
  }

  const sorted = [...tiers].sort((a, b) => Number(a.minQty) - Number(b.minQty));

  if (quantity < Number(sorted[0].minQty)) {
    return sorted[0];
  }

  const exactMatch = sorted.find(
    (tier) => quantity >= Number(tier.minQty) && quantity <= Number(tier.maxQty)
  );
  if (exactMatch) {
    return exactMatch;
  }

  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    if (quantity >= Number(sorted[i].minQty)) {
      return sorted[i];
    }
  }

  return sorted[sorted.length - 1];
}

/**
 * Resolves the quoting supplier's own Product ID for an OrderItem, preferring
 * the candidate's explicit `listingId` before falling back to `resolvedListingId`
 * or `item.productId` (only when owned by `supplierId`).
 */
export function resolveQuotingSupplierProductId(
  item: QuoteListingSyncItem | null | undefined,
  supplierId: string
): string | null {
  if (!item || !supplierId) return null;

  const candidateListingId = item.candidates?.find(
    (c) => c.supplierId === supplierId && typeof c.listingId === "string" && c.listingId.length > 0
  )?.listingId;
  if (candidateListingId) {
    return candidateListingId;
  }

  if (
    item.supplierId === supplierId &&
    typeof item.resolvedListingId === "string" &&
    item.resolvedListingId.length > 0
  ) {
    return item.resolvedListingId;
  }

  if (item.product?.supplierId === supplierId) {
    const ownedId = item.product.id ?? item.productId;
    if (typeof ownedId === "string" && ownedId.length > 0) {
      return ownedId;
    }
  }

  return null;
}

const PRODUCT_SYNC_SELECT = {
  id: true,
  supplierId: true,
  basePrice: true,
  unit: true,
  canonicalProductId: true,
  pricingTiers: {
    orderBy: { minQty: "asc" as const },
    select: {
      id: true,
      minQty: true,
      maxQty: true,
      tierPrice: true,
    },
  },
};

/**
 * Updates the quoting supplier's Product listing (basePrice and/or the single
 * applicable PricingTier) when `quotedUnitPrice` differs from the supplier's
 * current listed price for `quantity`.
 */
export async function syncSupplierListingPriceFromQuote(
  tx: any,
  params: {
    supplierId: string;
    quotedUnitPrice: number;
    quantity: number;
    item: QuoteListingSyncItem;
  }
): Promise<SyncSupplierListingPriceResult> {
  const { supplierId, quotedUnitPrice, quantity, item } = params;

  if (!Number.isFinite(quotedUnitPrice) || quotedUnitPrice <= 0) {
    return { updated: false };
  }
  if (!tx?.product?.findFirst || !tx?.product?.update) {
    return { updated: false };
  }

  const nextPrice = roundPrice2(quotedUnitPrice);
  const directProductId = resolveQuotingSupplierProductId(item, supplierId);

  let product = directProductId
    ? await tx.product.findFirst({
        where: { id: directProductId, supplierId },
        select: PRODUCT_SYNC_SELECT,
      })
    : null;

  if (!product) {
    const canonicalProductId =
      item.canonicalProductId ?? item.product?.canonicalProductId ?? null;
    if (canonicalProductId) {
      product = await tx.product.findFirst({
        where: { supplierId, canonicalProductId, isActive: true },
        orderBy: [{ basePrice: "asc" }, { updatedAt: "desc" }],
        select: PRODUCT_SYNC_SELECT,
      });
    }
  }

  if (!product || product.supplierId !== supplierId) {
    return { updated: false };
  }

  const previousBasePrice = roundPrice2(Number(product.basePrice));
  const tiers: QuoteListingSyncTier[] = Array.isArray(product.pricingTiers)
    ? [...product.pricingTiers].sort((a, b) => Number(a.minQty) - Number(b.minQty))
    : [];

  if (tiers.length > 0) {
    const applicableTier = findApplicablePricingTier(tiers, quantity);
    if (!applicableTier) {
      return { updated: false, productId: product.id };
    }

    const listedTierPrice = roundPrice2(Number(applicableTier.tierPrice));
    if (listedTierPrice === nextPrice) {
      return { updated: false, productId: product.id };
    }

    if (tx?.pricingTier?.update) {
      await tx.pricingTier.update({
        where: { id: applicableTier.id },
        data: { tierPrice: nextPrice },
      });
    }

    const shouldUpdateBasePrice =
      (tiers.length === 1 || applicableTier.id === tiers[0].id) &&
      previousBasePrice !== nextPrice;

    if (shouldUpdateBasePrice) {
      await tx.product.update({
        where: { id: product.id },
        data: { basePrice: nextPrice },
      });
    }

    return {
      updated: true,
      productId: product.id,
      supplierId: product.supplierId,
      canonicalProductId: product.canonicalProductId ?? null,
      unit: product.unit,
      updatedTierId: applicableTier.id,
      previousBasePrice,
      newBasePrice: shouldUpdateBasePrice ? nextPrice : null,
      basePriceUpdated: shouldUpdateBasePrice,
    };
  }

  if (previousBasePrice === nextPrice) {
    return { updated: false, productId: product.id };
  }

  await tx.product.update({
    where: { id: product.id },
    data: { basePrice: nextPrice },
  });

  return {
    updated: true,
    productId: product.id,
    supplierId: product.supplierId,
    canonicalProductId: product.canonicalProductId ?? null,
    unit: product.unit,
    updatedTierId: null,
    previousBasePrice,
    newBasePrice: nextPrice,
    basePriceUpdated: true,
  };
}
