import { formatCurrency } from "./currency";

export type MarketScrollTierTone = "untapped" | "upside" | "growing" | "leader" | "urgent";

export type MarketScrollItem = {
  id: string;
  kind: "opportunity" | "action-rfq" | "action-dispatch" | "momentum";
  category: string;
  badge: string;
  headline: string;
  primaryValue: string;
  subValue: string;
  sharePercent: number | null;
  tierLabel: string | null;
  tierTone: MarketScrollTierTone;
  ctaLabel: string;
  href: string;
};

export type CategoryMarketMetric = {
  categoryId: string;
  category: string;
  total30dQty: number;
  total30dValue: number;
  my30dQty: number;
  my30dValue: number;
  totalAllQty: number;
  totalAllValue: number;
  myAllQty: number;
  myAllValue: number;
};

export type SupplierActionMetrics = {
  openRfqCount: number;
  openRfqValue: number;
  pendingDispatchCount: number;
  pendingDispatchValue: number;
  deliveredOrderCount: number;
  deliveredOrderValue: number;
};

const MILESTONE_TARGETS = [5, 10, 25, 50, 100, 250, 500, 1000];

function resolveNextMilestone(deliveredCount: number): number {
  const next = MILESTONE_TARGETS.find((target) => target > deliveredCount);
  if (next) return next;
  return Math.ceil((deliveredCount + 1) / 500) * 500;
}

function classifyShareTier(sharePercent: number): {
  tierLabel: string;
  tierTone: MarketScrollTierTone;
  ctaLabel: string;
  href: string;
} {
  if (sharePercent <= 0) {
    return {
      tierLabel: "0% captured · Untapped demand",
      tierTone: "untapped",
      ctaLabel: "Win orders →",
      href: "/rfqs",
    };
  }
  if (sharePercent < 25) {
    return {
      tierLabel: `${sharePercent}% share · High upside`,
      tierTone: "upside",
      ctaLabel: "Grow share →",
      href: "/rfqs",
    };
  }
  if (sharePercent < 50) {
    return {
      tierLabel: `${sharePercent}% share · Growing fast`,
      tierTone: "growing",
      ctaLabel: "Keep scaling →",
      href: "/orders",
    };
  }
  return {
    tierLabel: `${sharePercent}% share · Category Leader`,
    tierTone: "leader",
    ctaLabel: "Defend #1 →",
    href: "/orders",
  };
}

function buildCategoryOpportunityItem(metric: CategoryMarketMetric): MarketScrollItem {
  const use30d = metric.total30dQty > 0;
  const activeTotalQty = use30d ? metric.total30dQty : metric.totalAllQty;
  const activeTotalValue = use30d ? metric.total30dValue : metric.totalAllValue;
  const activeMyQty = use30d ? metric.my30dQty : metric.myAllQty;
  const activeMyValue = use30d ? metric.my30dValue : metric.myAllValue;
  const windowLabel = use30d ? "30d" : "All-Time";

  if (activeTotalQty <= 0) {
    return {
      id: `opp-${metric.categoryId}`,
      kind: "opportunity",
      category: metric.category,
      badge: "OPEN MARKET",
      headline: `${metric.category} Catalog Ready`,
      primaryValue: "Ready for incoming orders",
      subValue: "Keep pricing sharp & respond fast to win first RFQs",
      sharePercent: 0,
      tierLabel: "0% captured · Untapped demand",
      tierTone: "untapped",
      ctaLabel: "Check RFQs →",
      href: "/rfqs",
    };
  }

  const sharePercent = Math.min(100, Math.max(0, Math.round((activeMyQty / activeTotalQty) * 100)));
  const unclaimedValue = Math.max(0, activeTotalValue - activeMyValue);
  const tier = classifyShareTier(sharePercent);

  const primaryValue =
    unclaimedValue > 0
      ? `${formatCurrency(unclaimedValue)} up for grabs`
      : `${formatCurrency(activeMyValue)} delivered by you`;

  const subValue =
    unclaimedValue > 0
      ? `You delivered ${formatCurrency(activeMyValue)} (${activeMyQty.toLocaleString("en-IN")} of ${activeTotalQty.toLocaleString("en-IN")} units)`
      : `${activeMyQty.toLocaleString("en-IN")} units · 100% of ${windowLabel.toLowerCase()} category volume`;

  return {
    id: `opp-${metric.categoryId}`,
    kind: "opportunity",
    category: metric.category,
    badge: `${windowLabel.toUpperCase()} DEMAND`,
    headline: `${metric.category}`,
    primaryValue,
    subValue,
    sharePercent,
    tierLabel: tier.tierLabel,
    tierTone: tier.tierTone,
    ctaLabel: tier.ctaLabel,
    href: tier.href,
  };
}

/**
 * Builds comparative category opportunity chips plus live RFQ/dispatch/milestone
 * action cards so the dashboard scroller highlights unclaimed revenue and next
 * deliveries without leaking buyer identities or competitor vendor details.
 */
export function buildMarketScrollItems(
  categoryMetrics: CategoryMarketMetric[],
  actions: SupplierActionMetrics,
): MarketScrollItem[] {
  const actionCards: MarketScrollItem[] = [];

  if (actions.openRfqCount > 0) {
    actionCards.push({
      id: "action-rfq",
      kind: "action-rfq",
      category: "Open RFQs",
      badge: "ACTION REQUIRED",
      headline: `${actions.openRfqCount} Open ${actions.openRfqCount === 1 ? "RFQ" : "RFQs"} Awaiting Quote`,
      primaryValue: `${formatCurrency(actions.openRfqValue)} potential value`,
      subValue: "Respond quickly before competing quotes lock this order",
      sharePercent: null,
      tierLabel: "Quote fast to win",
      tierTone: "urgent",
      ctaLabel: "Quote now →",
      href: "/rfqs",
    });
  }

  if (actions.pendingDispatchCount > 0) {
    actionCards.push({
      id: "action-dispatch",
      kind: "action-dispatch",
      category: "Ready to Dispatch",
      badge: "DISPATCH NOW",
      headline: `${actions.pendingDispatchCount} Confirmed ${actions.pendingDispatchCount === 1 ? "Order" : "Orders"}`,
      primaryValue: `${formatCurrency(actions.pendingDispatchValue)} awaiting dispatch`,
      subValue: "Complete delivery to unlock payout & boost RFQ priority",
      sharePercent: null,
      tierLabel: "Faster delivery = more orders",
      tierTone: "urgent",
      ctaLabel: "Dispatch →",
      href: "/orders",
    });
  }

  const nextMilestone = resolveNextMilestone(actions.deliveredOrderCount);
  const remaining = Math.max(1, nextMilestone - actions.deliveredOrderCount);
  const milestoneCard: MarketScrollItem =
    actions.deliveredOrderCount > 0
      ? {
          id: "action-momentum",
          kind: "momentum",
          category: "Delivery Streak",
          badge: "MOMENTUM",
          headline: `${actions.deliveredOrderCount} ${actions.deliveredOrderCount === 1 ? "Order" : "Orders"} Delivered`,
          primaryValue: `${formatCurrency(actions.deliveredOrderValue)} fulfilled`,
          subValue: `${remaining} more ${remaining === 1 ? "delivery" : "deliveries"} to hit your ${nextMilestone}-order milestone`,
          sharePercent: Math.min(100, Math.round((actions.deliveredOrderCount / nextMilestone) * 100)),
          tierLabel: `${actions.deliveredOrderCount}/${nextMilestone} milestone`,
          tierTone: "growing",
          ctaLabel: "Deliver more →",
          href: "/orders",
        }
      : {
          id: "action-momentum",
          kind: "momentum",
          category: "Delivery Boost",
          badge: "GROW PRIORITY",
          headline: "Unlock Higher RFQ Rank",
          primaryValue: "Complete your first delivery",
          subValue: "On-time deliveries lift your visibility on matching buyer RFQs",
          sharePercent: 0,
          tierLabel: `0/${nextMilestone} milestone`,
          tierTone: "upside",
          ctaLabel: "View RFQs →",
          href: "/rfqs",
        };

  // Sort opportunity cards so categories with the biggest unclaimed gap appear first
  const opportunityCards = [...categoryMetrics]
    .sort((a, b) => {
      const gapA = (a.total30dQty > 0 ? a.total30dValue - a.my30dValue : a.totalAllValue - a.myAllValue);
      const gapB = (b.total30dQty > 0 ? b.total30dValue - b.my30dValue : b.totalAllValue - b.myAllValue);
      return gapB - gapA;
    })
    .map(buildCategoryOpportunityItem);

  if (opportunityCards.length === 0 && actionCards.length === 0) {
    return [];
  }

  // Interleave action cards and milestone card cleanly across opportunity cards
  const queue = [...actionCards, milestoneCard];
  const combined: MarketScrollItem[] = [];

  if (queue.length > 0 && opportunityCards.length > 0) {
    let qIdx = 0;
    opportunityCards.forEach((opp, idx) => {
      if (idx === 0 && actionCards.length > 0) {
        combined.push(queue[qIdx++]);
      }
      combined.push(opp);
      if (qIdx < queue.length && (idx % 2 === 1 || idx === opportunityCards.length - 1)) {
        combined.push(queue[qIdx++]);
      }
    });
    while (qIdx < queue.length) {
      combined.push(queue[qIdx++]);
    }
    return combined;
  }

  return [...queue, ...opportunityCards];
}

