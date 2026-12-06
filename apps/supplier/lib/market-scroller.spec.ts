import { describe, expect, it } from "vitest";
import { buildMarketScrollItems, type CategoryMarketMetric, type SupplierActionMetrics } from "./market-scroller";

function metric(overrides: Partial<CategoryMarketMetric> = {}): CategoryMarketMetric {
  return {
    categoryId: "cat-steel",
    category: "TMT Steel",
    total30dQty: 1000,
    total30dValue: 5000000,
    my30dQty: 120,
    my30dValue: 600000,
    totalAllQty: 2000,
    totalAllValue: 10000000,
    myAllQty: 240,
    myAllValue: 1200000,
    ...overrides,
  };
}

function actions(overrides: Partial<SupplierActionMetrics> = {}): SupplierActionMetrics {
  return {
    openRfqCount: 0,
    openRfqValue: 0,
    pendingDispatchCount: 0,
    pendingDispatchValue: 0,
    deliveredOrderCount: 0,
    deliveredOrderValue: 0,
    ...overrides,
  };
}

describe("buildMarketScrollItems", () => {
  it("merges platform vs supplier metrics into an unclaimed revenue opportunity card with tiered share copy", () => {
    const items = buildMarketScrollItems([metric()], actions({ deliveredOrderCount: 3, deliveredOrderValue: 450000 }));
    const steelCard = items.find((i) => i.id === "opp-cat-steel");

    expect(steelCard).toBeDefined();
    expect(steelCard?.badge).toBe("30D DEMAND");
    expect(steelCard?.primaryValue).toBe("₹44,00,000.00 up for grabs");
    expect(steelCard?.subValue).toContain("₹6,00,000.00");
    expect(steelCard?.subValue).toContain("120 of 1,000 units");
    expect(steelCard?.sharePercent).toBe(12);
    expect(steelCard?.tierLabel).toBe("12% share · High upside");
    expect(steelCard?.tierTone).toBe("upside");
    expect(steelCard?.href).toBe("/rfqs");
  });

  it("classifies 0% share, growing (25-49%), and leader (>=50%) tiers accurately", () => {
    const items = buildMarketScrollItems(
      [
        metric({ categoryId: "c0", category: "Sand", total30dQty: 100, total30dValue: 100000, my30dQty: 0, my30dValue: 0 }),
        metric({ categoryId: "c1", category: "Bricks", total30dQty: 100, total30dValue: 100000, my30dQty: 30, my30dValue: 30000 }),
        metric({ categoryId: "c2", category: "Cement", total30dQty: 100, total30dValue: 100000, my30dQty: 100, my30dValue: 100000 }),
      ],
      actions(),
    );

    const sand = items.find((i) => i.id === "opp-c0");
    const bricks = items.find((i) => i.id === "opp-c1");
    const cement = items.find((i) => i.id === "opp-c2");

    expect(sand?.tierTone).toBe("untapped");
    expect(sand?.tierLabel).toBe("0% captured · Untapped demand");

    expect(bricks?.tierTone).toBe("growing");
    expect(bricks?.tierLabel).toBe("30% share · Growing fast");

    expect(cement?.tierTone).toBe("leader");
    expect(cement?.tierLabel).toBe("100% share · Category Leader");
    expect(cement?.primaryValue).toBe("₹1,00,000.00 delivered by you");
  });

  it("injects open RFQ, pending dispatch, and delivery milestone action cards when actionable", () => {
    const items = buildMarketScrollItems(
      [metric()],
      actions({
        openRfqCount: 2,
        openRfqValue: 250000,
        pendingDispatchCount: 1,
        pendingDispatchValue: 95000,
        deliveredOrderCount: 7,
        deliveredOrderValue: 820000,
      }),
    );

    const rfq = items.find((i) => i.kind === "action-rfq");
    const dispatch = items.find((i) => i.kind === "action-dispatch");
    const momentum = items.find((i) => i.kind === "momentum");

    expect(rfq).toMatchObject({
      badge: "ACTION REQUIRED",
      headline: "2 Open RFQs Awaiting Quote",
      primaryValue: "₹2,50,000.00 potential value",
      href: "/rfqs",
      tierTone: "urgent",
    });

    expect(dispatch).toMatchObject({
      badge: "DISPATCH NOW",
      headline: "1 Confirmed Order",
      primaryValue: "₹95,000.00 awaiting dispatch",
      href: "/orders",
      tierTone: "urgent",
    });

    expect(momentum).toMatchObject({
      badge: "MOMENTUM",
      headline: "7 Orders Delivered",
      primaryValue: "₹8,20,000.00 fulfilled",
      tierLabel: "7/10 milestone",
      sharePercent: 70,
      href: "/orders",
    });
    expect(momentum?.subValue).toBe("3 more deliveries to hit your 10-order milestone");
  });

  it("falls back to all-time totals when 30-day window has zero orders", () => {
    const items = buildMarketScrollItems(
      [
        metric({
          total30dQty: 0,
          total30dValue: 0,
          my30dQty: 0,
          my30dValue: 0,
          totalAllQty: 500,
          totalAllValue: 250000,
          myAllQty: 100,
          myAllValue: 50000,
        }),
      ],
      actions(),
    );

    const card = items.find((i) => i.id === "opp-cat-steel");
    expect(card?.badge).toBe("ALL-TIME DEMAND");
    expect(card?.primaryValue).toBe("₹2,00,000.00 up for grabs");
    expect(card?.sharePercent).toBe(20);
  });

  it("returns empty array when supplier has no categories and no pending actions", () => {
    expect(buildMarketScrollItems([], actions())).toEqual([]);
  });
});

