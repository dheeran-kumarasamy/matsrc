export const dynamic = "force-dynamic";

import { requireSupplierSession } from "@/lib/supplier-session";
import { SupplierFabMenu } from "@/components/supplier/SupplierFabMenu";
import { MarketScroller } from "@/components/supplier/MarketScroller";
import { DashboardQueueSwitcher } from "@/components/supplier/DashboardQueueSwitcher";
import { AggregationPoolsWidget } from "@/components/supplier/AggregationPoolsWidget";
import { DistrictPricingWidget } from "@/components/supplier/DistrictPricingWidget";
import { MarketIntelligenceSummaryWidget } from "@/components/supplier/MarketIntelligenceSummaryWidget";
import { SupplierRatingsPanel } from "@/components/supplier/SupplierRatingsPanel";
import {
  getSupplierDashboardData,
  getMarketScrollerData,
  getSupplierListings,
  getSupplierAggregationPools,
  getSupplierDistrictPricing,
  getSupplierRatingsSummaryData,
} from "@/lib/supplier-data";
import { getMarketIntelligenceSummary } from "@/lib/market-intelligence-data";

export default async function SupplierDashboardPage() {
  const { email } = await requireSupplierSession();
  const [
    { kpis, orders, pendingEnquiries },
    scrollerItems,
    listings,
    aggregationPools,
    districtPricingRows,
    marketIntelligenceSummary,
    ratingsSummary,
  ] = await Promise.all([
    getSupplierDashboardData(email),
    getMarketScrollerData(email),
    getSupplierListings(email),
    getSupplierAggregationPools(email),
    getSupplierDistrictPricing(email),
    getMarketIntelligenceSummary(email),
    getSupplierRatingsSummaryData(email),
  ]);

  return (
    <div className="space-y-6">
      <MarketScroller initialItems={scrollerItems} />

      <DashboardQueueSwitcher kpis={kpis} orders={orders} listings={listings} pendingEnquiries={pendingEnquiries} />

      <SupplierRatingsPanel data={ratingsSummary} />

      <AggregationPoolsWidget pools={aggregationPools} />

      <DistrictPricingWidget initialRows={districtPricingRows} />

      <MarketIntelligenceSummaryWidget summary={marketIntelligenceSummary} />

      <SupplierFabMenu />
    </div>
  );
}
