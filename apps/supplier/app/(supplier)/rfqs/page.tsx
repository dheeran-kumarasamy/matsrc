export const dynamic = "force-dynamic";

import { requireSupplierSession } from "@/lib/supplier-session";
import { RfqCard } from "@/components/supplier/RfqCard";
import { QuoteResponseForm } from "@/components/supplier/QuoteResponseForm";
import { getSupplierRfqs, type SupplierRfqCard } from "@/lib/supplier-data";
import { getRfqMarketGuidance } from "@/lib/market-intelligence-data";
import { AutoRefresh } from "@/components/supplier/AutoRefresh";

export default async function SupplierRfqsPage({ searchParams }: { searchParams?: { respond?: string } }) {
  const { email, user } = await requireSupplierSession();
  const isApproved = user.kycStatus === "APPROVED";
  if (!isApproved) {
    return (
      <section className="panel space-y-2 p-5">
        <h3 className="text-xl font-extrabold text-slate-900">Open RFQs &amp; Enquiries</h3>
        <p className="text-sm text-slate-600">
          RFQs and enquiries are hidden until Admin approves your vendor account.
        </p>
      </section>
    );
  }
  const rfqs = await getSupplierRfqs(email);

  // Phase 6B — RFQ Quote Assist (spec §7): fetch read-only, aggregate-only
  // market guidance per RFQ material. Best-effort — a failure for one RFQ
  // must never break the page or the other RFQ cards.
  const guidanceByRfqId = new Map<string, Awaited<ReturnType<typeof getRfqMarketGuidance>>>();
  await Promise.all(
    rfqs.map(async (rfq) => {
      try {
        const guidance = await getRfqMarketGuidance(rfq.material);
        guidanceByRfqId.set(rfq.id, guidance);
      } catch (error) {
        console.error(`Failed to load RFQ market guidance for ${rfq.id}:`, error);
        guidanceByRfqId.set(rfq.id, null);
      }
    })
  );

  return (
    <section className="space-y-3">
      <AutoRefresh intervalMs={5000} />
      <div className="panel p-5">
        <h3 className="text-xl font-extrabold text-slate-900">Open RFQs & Enquiries</h3>
        <p className="text-sm text-slate-600">Respond quickly to improve ranking in builder procurement decisions.</p>
      </div>
      <QuoteResponseForm rfqId={searchParams?.respond ?? null} />
      {rfqs.length === 0 ? (
        <div className="panel p-5">
          <p className="text-sm text-slate-600">No open RFQs or enquiries right now.</p>
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {rfqs.map((rfq: SupplierRfqCard) => (
            <RfqCard key={rfq.id} rfq={rfq} marketGuidance={guidanceByRfqId.get(rfq.id) ?? null} />
          ))}
        </div>
      )}
    </section>
  );
}
