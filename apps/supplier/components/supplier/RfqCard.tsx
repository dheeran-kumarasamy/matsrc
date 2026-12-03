import Link from "next/link";
import { formatProductPrice } from "@/lib/currency";
import { RfqQuoteAssistPanel, type RfqMarketGuidanceView } from "./RfqQuoteAssistPanel";

type Rfq = {
  id: string;
  // Meaningful Enquiry ID (e.g. "ABC-SITE01-000123") — only set for
  // source==="ENQUIRY" cards. See packages/db/lib/enquiry-id.ts.
  enquiryId?: string;
  material: string;
  quantity: string;
  pincode: string;
  dueBy: string;
  latestQuote?: {
    price: string;
    validUntil: string | null;
  } | null;
  hasSubmittedQuote?: boolean;
  // "RFQ": a real QuickRequest — respond via the Quote form on this page.
  // "ENQUIRY": a PLACED order enquiry surfaced here so this page is never
  // empty (see getSupplierRfqs in lib/supplier-data.ts) — respond via
  // Confirm/Decline on the order detail page instead, since that's the
  // action that actually applies to an Order/OrderItem.
  source?: "RFQ" | "ENQUIRY";
};

export function RfqCard({ rfq, marketGuidance }: { rfq: Rfq; marketGuidance?: RfqMarketGuidanceView }) {
  const isEnquiry = rfq.source === "ENQUIRY";

  return (
    <article className="panel p-4">
      <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
        {isEnquiry ? `Enquiry #${rfq.enquiryId ?? rfq.id}` : `RFQ #${rfq.id}`}
      </p>
      <h3 className="mt-2 text-lg font-extrabold text-slate-900">{rfq.material}</h3>
      <p className="mt-1 text-sm text-slate-700">Qty: {rfq.quantity}</p>
      <p className="text-sm text-slate-700">Delivery: {rfq.pincode}</p>
      <p className="text-sm text-slate-500">{isEnquiry ? "Delivery due" : "Bid due"}: {rfq.dueBy}</p>
      {isEnquiry ? (
        rfq.hasSubmittedQuote || rfq.latestQuote ? (
          <p className="mt-2 text-sm font-semibold text-emerald-700">Quotation submitted</p>
        ) : null
      ) : rfq.latestQuote ? (
        <p className="mt-2 text-sm font-semibold text-emerald-700">Quoted: {formatProductPrice(rfq.latestQuote.price)}</p>
      ) : null}
      {isEnquiry ? (
        <Link href={`/orders/${rfq.id}`} className="mt-4 inline-flex rounded-lg bg-orange-500 px-3 py-2 text-sm font-bold text-white">
          Confirm or Decline
        </Link>
      ) : (
        <Link href={`/rfqs?respond=${rfq.id}`} className="mt-4 inline-flex rounded-lg bg-orange-500 px-3 py-2 text-sm font-bold text-white">
          Respond with Quote
        </Link>
      )}
      {marketGuidance ? <RfqQuoteAssistPanel rfqId={rfq.id} guidance={marketGuidance} /> : null}
    </article>
  );
}
