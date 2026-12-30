type Props = {
  params: { id: string };
};

import { adminApiGet } from "@/lib/api";
import {
  AdminVendorReviewPanel,
  type ConsolidatedVendorRating,
  type VendorAdminReviewItem,
  type VendorBuyerRatingItem,
  type VendorOrderOption,
} from "@/components/admin/AdminVendorReviewPanel";
import { RevealPiiCard } from "@/components/admin/RevealPiiCard";
import {
  VendorActivityPerformancePanel,
  type VendorActivityResponse,
} from "@/components/admin/VendorActivityPerformancePanel";
import { VendorDecisionActions } from "@/components/admin/VendorDecisionActions";
import { requireMenu } from "@/lib/rbac";

type VendorDetailResponse = {
  id: string;
  name: string | null;
  email?: string | null;
  phone?: string | null;
  whatsappNumber?: string | null;
  gstin?: string | null;
  piiMasked?: boolean;
  supplierProfile: {
    id: string;
    companyName: string;
    gstin?: string | null;
    bisLicenceNo?: string | null;
  } | null;
  kycDocuments: Array<{ id: string; type: string; fileUrl: string }>;
  consolidatedRating: ConsolidatedVendorRating | null;
  buyerRatings: VendorBuyerRatingItem[];
  adminReviews: VendorAdminReviewItem[];
  recentOrders: VendorOrderOption[];
};

export default async function VendorReviewPage({ params }: Props) {
  await requireMenu("vendors");

  const [vendor, activity] = await Promise.all([
    adminApiGet<VendorDetailResponse>(`/admin/vendors/${params.id}`).catch(() => null),
    adminApiGet<VendorActivityResponse>(`/admin/vendors/${params.id}/activity`).catch(() => null),
  ]);

  const documents = vendor?.kycDocuments || [];

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <section className="panel p-5">
          <h3 className="text-xl font-extrabold text-slate-950">Vendor Review #{params.id}</h3>
          <p className="mt-1 text-sm text-slate-600">
            {vendor?.supplierProfile?.companyName || vendor?.name || "Unknown Vendor"} · Supplier
          </p>
          <div className="mt-4 space-y-3">
            {documents.map((doc) => (
              <div key={doc.id} className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2">
                <span className="text-sm font-semibold text-slate-800">{doc.type}</span>
                <a href={doc.fileUrl} target="_blank" rel="noreferrer" className="rounded-md border border-slate-300 px-3 py-1 text-xs font-semibold text-slate-700">Open</a>
              </div>
            ))}
          </div>
        </section>
        <aside className="panel p-5">
          <h4 className="text-lg font-bold text-slate-950">Decision</h4>
          <VendorDecisionActions vendorId={params.id} />
        </aside>
      </div>

      <RevealPiiCard
        targetType="vendor"
        targetId={vendor?.id ?? params.id}
        initialMasked={Boolean(vendor?.piiMasked)}
        initialData={{
          email: vendor?.email ?? null,
          phone: vendor?.phone ?? null,
          whatsappNumber: vendor?.whatsappNumber ?? null,
          gstin: vendor?.gstin ?? vendor?.supplierProfile?.gstin ?? null,
          bisLicenceNo: vendor?.supplierProfile?.bisLicenceNo ?? null,
        }}
      />

      <VendorActivityPerformancePanel activity={activity} />

      <AdminVendorReviewPanel
        vendorId={vendor?.id ?? params.id}
        hasSupplierProfile={Boolean(vendor?.supplierProfile?.id)}
        consolidatedRating={vendor?.consolidatedRating ?? null}
        buyerRatings={vendor?.buyerRatings ?? []}
        adminReviews={vendor?.adminReviews ?? []}
        recentOrders={vendor?.recentOrders ?? []}
      />
    </div>
  );
}