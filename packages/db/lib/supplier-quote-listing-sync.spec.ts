import { describe, expect, it, vi } from "vitest";
import {
  findApplicablePricingTier,
  resolveQuotingSupplierProductId,
  syncSupplierListingPriceFromQuote,
} from "./supplier-quote-listing-sync";

function makeProductTx(productRow: any | null) {
  const pricingTierUpdates: any[] = [];
  const productUpdates: any[] = [];
  const findFirstCalls: any[] = [];

  const tx = {
    product: {
      findFirst: vi.fn(async (args: any) => {
        findFirstCalls.push(args);
        if (!productRow) return null;
        if (args?.where?.supplierId && productRow.supplierId !== args.where.supplierId) {
          return null;
        }
        if (args?.where?.id && productRow.id !== args.where.id) {
          return null;
        }
        return productRow;
      }),
      update: vi.fn(async (args: any) => {
        productUpdates.push(args);
        return { ...productRow, ...args.data };
      }),
    },
    pricingTier: {
      update: vi.fn(async (args: any) => {
        pricingTierUpdates.push(args);
        return args.data;
      }),
    },
  };

  return { tx, pricingTierUpdates, productUpdates, findFirstCalls };
}

describe("findApplicablePricingTier", () => {
  const tiers = [
    { id: "t1", minQty: 1, maxQty: 10, tierPrice: 500 },
    { id: "t2", minQty: 11, maxQty: 50, tierPrice: 480 },
    { id: "t3", minQty: 51, maxQty: 200, tierPrice: 460 },
  ];

  it("matches exact quantity range boundaries", () => {
    expect(findApplicablePricingTier(tiers, 1)?.id).toBe("t1");
    expect(findApplicablePricingTier(tiers, 10)?.id).toBe("t1");
    expect(findApplicablePricingTier(tiers, 25)?.id).toBe("t2");
    expect(findApplicablePricingTier(tiers, 200)?.id).toBe("t3");
  });

  it("handles sub-minimum, gap quantities, and above-max quantities consistently with resolution", () => {
    expect(findApplicablePricingTier(tiers, 0.5)?.id).toBe("t1");
    expect(findApplicablePricingTier(tiers, 10.5)?.id).toBe("t1");
    expect(findApplicablePricingTier(tiers, 350)?.id).toBe("t3");
  });
});

describe("resolveQuotingSupplierProductId", () => {
  it("prefers candidate listingId for the quoting supplier over OrderItem.productId", () => {
    const resolved = resolveQuotingSupplierProductId(
      {
        productId: "prod-sup-a",
        supplierId: "sup-a",
        resolvedListingId: "prod-sup-a",
        product: { id: "prod-sup-a", supplierId: "sup-a", canonicalProductId: "canon-1" },
        candidates: [
          { supplierId: "sup-a", listingId: "prod-sup-a" },
          { supplierId: "sup-b", listingId: "prod-sup-b" },
        ],
      },
      "sup-b"
    );

    expect(resolved).toBe("prod-sup-b");
  });

  it("never falls back to another supplier's OrderItem.productId", () => {
    const resolved = resolveQuotingSupplierProductId(
      {
        productId: "prod-sup-a",
        supplierId: "sup-a",
        product: { id: "prod-sup-a", supplierId: "sup-a", canonicalProductId: "canon-1" },
        candidates: [],
      },
      "sup-b"
    );

    expect(resolved).toBeNull();
  });
});

describe("syncSupplierListingPriceFromQuote", () => {
  it("updates ONLY the applicable mid-tier when quoted price differs, leaving basePrice and other tiers untouched", async () => {
    const { tx, pricingTierUpdates, productUpdates } = makeProductTx({
      id: "prod-1",
      supplierId: "sup-1",
      basePrice: "500.00",
      unit: "MT",
      canonicalProductId: "canon-1",
      pricingTiers: [
        { id: "tier-1", minQty: 1, maxQty: 10, tierPrice: "500.00" },
        { id: "tier-2", minQty: 11, maxQty: 50, tierPrice: "480.00" },
        { id: "tier-3", minQty: 51, maxQty: 200, tierPrice: "460.00" },
      ],
    });

    const result = await syncSupplierListingPriceFromQuote(tx, {
      supplierId: "sup-1",
      quotedUnitPrice: 450,
      quantity: 20,
      item: {
        productId: "prod-1",
        supplierId: "sup-1",
        product: { id: "prod-1", supplierId: "sup-1", canonicalProductId: "canon-1" },
      },
    });

    expect(result).toMatchObject({
      updated: true,
      productId: "prod-1",
      updatedTierId: "tier-2",
      basePriceUpdated: false,
      newBasePrice: null,
    });
    expect(pricingTierUpdates).toEqual([
      { where: { id: "tier-2" }, data: { tierPrice: 450 } },
    ]);
    expect(productUpdates).toHaveLength(0);
  });

  it("updates first tier AND basePrice when quote applies to the base (first) tier", async () => {
    const { tx, pricingTierUpdates, productUpdates } = makeProductTx({
      id: "prod-1",
      supplierId: "sup-1",
      basePrice: "500.00",
      unit: "MT",
      canonicalProductId: "canon-1",
      pricingTiers: [
        { id: "tier-1", minQty: 1, maxQty: 10, tierPrice: "500.00" },
        { id: "tier-2", minQty: 11, maxQty: 50, tierPrice: "480.00" },
      ],
    });

    const result = await syncSupplierListingPriceFromQuote(tx, {
      supplierId: "sup-1",
      quotedUnitPrice: 470,
      quantity: 5,
      item: {
        productId: "prod-1",
        supplierId: "sup-1",
        product: { id: "prod-1", supplierId: "sup-1", canonicalProductId: "canon-1" },
      },
    });

    expect(result).toMatchObject({
      updated: true,
      productId: "prod-1",
      updatedTierId: "tier-1",
      basePriceUpdated: true,
      previousBasePrice: 500,
      newBasePrice: 470,
    });
    expect(pricingTierUpdates).toEqual([
      { where: { id: "tier-1" }, data: { tierPrice: 470 } },
    ]);
    expect(productUpdates).toEqual([
      { where: { id: "prod-1" }, data: { basePrice: 470 } },
    ]);
  });

  it("updates Product.basePrice directly when the product has no PricingTier rows", async () => {
    const { tx, pricingTierUpdates, productUpdates } = makeProductTx({
      id: "prod-1",
      supplierId: "sup-1",
      basePrice: "500.00",
      unit: "MT",
      canonicalProductId: null,
      pricingTiers: [],
    });

    const result = await syncSupplierListingPriceFromQuote(tx, {
      supplierId: "sup-1",
      quotedUnitPrice: 465,
      quantity: 12,
      item: {
        productId: "prod-1",
        supplierId: "sup-1",
        product: { id: "prod-1", supplierId: "sup-1", canonicalProductId: null },
      },
    });

    expect(result).toMatchObject({
      updated: true,
      productId: "prod-1",
      updatedTierId: null,
      basePriceUpdated: true,
      newBasePrice: 465,
    });
    expect(pricingTierUpdates).toHaveLength(0);
    expect(productUpdates).toEqual([
      { where: { id: "prod-1" }, data: { basePrice: 465 } },
    ]);
  });

  it("performs no updates when quoted price matches the applicable listed tier price", async () => {
    const { tx, pricingTierUpdates, productUpdates } = makeProductTx({
      id: "prod-1",
      supplierId: "sup-1",
      basePrice: "500.00",
      unit: "MT",
      canonicalProductId: "canon-1",
      pricingTiers: [
        { id: "tier-1", minQty: 1, maxQty: 10, tierPrice: "500.00" },
        { id: "tier-2", minQty: 11, maxQty: 50, tierPrice: "480.00" },
      ],
    });

    const result = await syncSupplierListingPriceFromQuote(tx, {
      supplierId: "sup-1",
      quotedUnitPrice: 480,
      quantity: 25,
      item: {
        productId: "prod-1",
        supplierId: "sup-1",
        product: { id: "prod-1", supplierId: "sup-1", canonicalProductId: "canon-1" },
      },
    });

    expect(result).toEqual({ updated: false, productId: "prod-1" });
    expect(pricingTierUpdates).toHaveLength(0);
    expect(productUpdates).toHaveLength(0);
  });

  it("updates only the quoting candidate supplier's own listing in multi-supplier enquiries", async () => {
    const { tx, pricingTierUpdates, findFirstCalls } = makeProductTx({
      id: "prod-sup-2",
      supplierId: "sup-2",
      basePrice: "510.00",
      unit: "MT",
      canonicalProductId: "canon-1",
      pricingTiers: [
        { id: "s2-t1", minQty: 1, maxQty: 10, tierPrice: "510.00" },
        { id: "s2-t2", minQty: 11, maxQty: 50, tierPrice: "495.00" },
      ],
    });

    const result = await syncSupplierListingPriceFromQuote(tx, {
      supplierId: "sup-2",
      quotedUnitPrice: 440,
      quantity: 30,
      item: {
        productId: "prod-sup-1",
        supplierId: "sup-1",
        resolvedListingId: "prod-sup-1",
        canonicalProductId: "canon-1",
        product: { id: "prod-sup-1", supplierId: "sup-1", canonicalProductId: "canon-1" },
        candidates: [
          { supplierId: "sup-1", listingId: "prod-sup-1" },
          { supplierId: "sup-2", listingId: "prod-sup-2" },
        ],
      },
    });

    expect(result).toMatchObject({
      updated: true,
      productId: "prod-sup-2",
      updatedTierId: "s2-t2",
      basePriceUpdated: false,
    });
    expect(findFirstCalls[0].where).toEqual({ id: "prod-sup-2", supplierId: "sup-2" });
    expect(pricingTierUpdates).toEqual([
      { where: { id: "s2-t2" }, data: { tierPrice: 440 } },
    ]);
  });

  it("ignores non-positive quoted prices without touching listing prices", async () => {
    const { tx, pricingTierUpdates, productUpdates } = makeProductTx({
      id: "prod-1",
      supplierId: "sup-1",
      basePrice: "500.00",
      unit: "MT",
      pricingTiers: [{ id: "tier-1", minQty: 1, maxQty: 10, tierPrice: "500.00" }],
    });

    const result = await syncSupplierListingPriceFromQuote(tx, {
      supplierId: "sup-1",
      quotedUnitPrice: 0,
      quantity: 5,
      item: { productId: "prod-1", supplierId: "sup-1" },
    });

    expect(result).toEqual({ updated: false });
    expect(pricingTierUpdates).toHaveLength(0);
    expect(productUpdates).toHaveLength(0);
  });
});
