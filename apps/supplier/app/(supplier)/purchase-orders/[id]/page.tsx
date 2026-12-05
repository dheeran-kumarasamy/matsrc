export const dynamic = "force-dynamic";

import { notFound, redirect } from "next/navigation";
import { auth } from "@/auth";
import { getSupplierPurchaseOrderDetail } from "@/lib/purchase-order-data";
import { PurchaseOrderAcknowledgeButton } from "@/components/supplier/PurchaseOrderAcknowledgeButton";
import { formatCurrency, formatProductPrice } from "@/lib/currency";

const STATUS_STYLES: Record<string, string> = {
  DRAFT: "bg-slate-100 text-slate-600 border-slate-200",
  ISSUED: "bg-amber-50 text-amber-700 border-amber-200",
  ACKNOWLEDGED: "bg-blue-50 text-blue-700 border-blue-200",
  FULFILLED: "bg-green-50 text-green-700 border-green-200",
};

export default async function SupplierPurchaseOrderDetailPage({ params }: { params: { id: string } }) {
  const session = await auth();
  if (!session?.user?.email) redirect("/sign-in");

  const po = await getSupplierPurchaseOrderDetail(params.id, session.user.email);
  if (!po) notFound();

  return (
    <section className="space-y-4">
      <div className="panel flex flex-wrap items-start justify-between gap-3 p-5">
        <div>
          <h3 className="text-xl font-extrabold text-slate-900">
            {po.poNumber}
            {po.version > 1 ? <span className="ml-2 text-sm text-slate-400">v{po.version}</span> : null}
          </h3>
          <p className="text-sm text-slate-600">Buyer: {po.buyerName}</p>
          {/* S15: the associated Order reference must be the same
              supplier-facing business identifier shown on the order
              pages (orderNumber ?? enquiryId), never the raw internal
              cuid `po.orderId` — see apps/supplier/lib/order-display.ts.
              The PO's own `poNumber` above is a separate identifier
              series and is unaffected. */}
          <p className="text-xs text-slate-400">Linked order: {po.orderReference}</p>
        </div>
        <span className={`rounded-full border px-3 py-1 text-xs font-semibold ${STATUS_STYLES[po.status] ?? ""}`}>
          {po.status}
        </span>
      </div>

      {po.status === "ISSUED" && po.approvedAt ? (
        <div className="panel border-blue-200 bg-blue-50 p-4 text-sm text-blue-800">
          Digitally approved by {po.approvedBy ?? "Buildohub"} on {new Date(po.approvedAt).toLocaleString()}. This
          e-signature equivalent replaces the need for a physical signature or stamp.
        </div>
      ) : null}

      <div className="panel overflow-hidden">
        <div className="border-b border-slate-200 px-4 py-3">
          <h4 className="font-semibold text-slate-800">Line Items</h4>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50 text-left text-slate-500">
              <tr>
                <th className="px-4 py-2 font-semibold">Product</th>
                <th className="px-4 py-2 font-semibold">Qty</th>
                <th className="px-4 py-2 font-semibold">Unit Price</th>
                <th className="px-4 py-2 font-semibold">GST %</th>
                <th className="px-4 py-2 font-semibold">Tax</th>
                <th className="px-4 py-2 font-semibold">Delivery</th>
                <th className="px-4 py-2 font-semibold">Fulfilled</th>
                <th className="px-4 py-2 font-semibold">Line Total</th>
              </tr>
            </thead>
            <tbody>
              {po.lineItems.map((li) => (
                <tr key={li.id} className="border-t border-slate-100">
                  <td className="px-4 py-2 text-slate-800">{li.productName}</td>
                  <td className="px-4 py-2 text-slate-700">
                    {li.quantity} {li.unit}
                  </td>
                  <td className="px-4 py-2 text-slate-700">{formatProductPrice(li.unitPrice)}</td>
                  <td className="px-4 py-2 text-slate-700">
                    {typeof li.taxRatePercent === "number" ? `${li.taxRatePercent}%` : "—"}
                  </td>
                  <td className="px-4 py-2 text-slate-700">{formatCurrency(li.tax)}</td>
                  <td className="px-4 py-2 text-slate-700">
                    {li.deliveryDate ? new Date(li.deliveryDate).toLocaleDateString() : "—"}
                  </td>
                  <td className="px-4 py-2 text-slate-700">
                    {li.fulfilledQuantity}/{li.quantity}
                  </td>
                  <td className="px-4 py-2 font-semibold text-slate-800">
                    {formatCurrency(li.lineTotal)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="space-y-1 border-t border-slate-200 px-4 py-3">
          {/* Explicit Subtotal / GST / Total breakdown — mirrors the PDF's
              own structure (see lib/purchase-order-pdf.ts) instead of
              folding tax silently into a single Total figure. */}
          <div className="flex items-center justify-between text-sm text-slate-600">
            <span>Subtotal (Taxable Value)</span>
            <span>{formatCurrency(po.subtotal)}</span>
          </div>
          <div className="flex items-center justify-between text-sm text-slate-600">
            <span>
              {(() => {
                const rates = Array.from(
                  new Set(po.lineItems.map((li) => li.taxRatePercent).filter((r) => typeof r === "number"))
                );
                return rates.length === 1 ? `GST @ ${rates[0]}%` : "GST";
              })()}
            </span>
            <span>{formatCurrency(po.taxAmount)}</span>
          </div>
          <div className="flex items-center justify-between pt-1">
            <span className="text-sm text-slate-500">Total</span>
            <span className="text-lg font-extrabold text-slate-900">{formatCurrency(po.total)}</span>
          </div>
        </div>
      </div>

      {po.notes ? (
        <div className="panel p-4">
          <h4 className="mb-1 font-semibold text-slate-800">Notes from buyer</h4>
          <p className="text-sm text-slate-600">{po.notes}</p>
        </div>
      ) : null}

      <div className="panel flex flex-wrap items-center justify-between gap-4 p-4">
        {/* C39 fix: the export endpoint (apps/web's
            /api/builder/purchase-orders/[id]/export, shared across both
            portals via po.exportUrl) now returns a real PDF with
            Content-Disposition: attachment, so the browser downloads it
            directly — target="_blank" is no longer needed and previously
            contributed to this always opening a new tab instead of
            downloading. */}
        <a
          href={`${po.exportUrl}?format=pdf`}
          className="rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700"
        >
          Download PO (PDF)
        </a>
        <div className="w-full max-w-xs sm:w-auto">
          <PurchaseOrderAcknowledgeButton poId={po.id} status={po.status} />
        </div>
      </div>
    </section>
  );
}
