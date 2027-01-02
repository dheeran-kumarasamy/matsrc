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
    region?: string | null;
    dispatchPincode?: string | null;
    serviceAreaMode?: "STRICT_AREAS" | "RADIUS_AROUND_ORIGIN" | null;
    serviceRadiusKm?: number | null;
    defaultFreightPerKmPerMt?: number | string | null;
    servesAllDistricts?: boolean;
    dispatchDistrict?: {
      id: string;
      code: string;
      name: string;
      state: { name: string };
    } | null;
    serviceAreas?: Array<{
      id: string;
      districtId: string;
      freightPerKmPerMt: number | string | null;
      estimatedDeliveryDays: number | null;
      district: { code: string; name: string; state: { name: string } };
    }>;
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

      {vendor?.supplierProfile ? (
        <section className="panel p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h4 className="text-lg font-bold text-slate-950">Service Areas &amp; Transport</h4>
              <p className="mt-0.5 text-xs text-slate-500">
                Used by AI sourcing to filter coverage and estimate freight (₹/km per MT).
              </p>
            </div>
            <span
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                vendor.supplierProfile.serviceAreaMode === "STRICT_AREAS"
                  ? "bg-slate-900 text-white"
                  : vendor.supplierProfile.serviceAreaMode === "RADIUS_AROUND_ORIGIN"
                    ? "bg-blue-100 text-blue-800"
                    : "bg-amber-100 text-amber-800"
              }`}
            >
              {vendor.supplierProfile.serviceAreaMode === "STRICT_AREAS"
                ? "Strict Listed Areas"
                : vendor.supplierProfile.serviceAreaMode === "RADIUS_AROUND_ORIGIN"
                  ? `Radius: ${vendor.supplierProfile.serviceRadiusKm ?? "?"} km`
                  : "Pending Confirmation"}
            </span>
          </div>

          <dl className="mt-4 grid gap-3 sm:grid-cols-4">
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
              <dt className="text-[11px] uppercase tracking-wide text-slate-500">Dispatch Origin</dt>
              <dd className="mt-0.5 text-sm font-semibold text-slate-900">
                {vendor.supplierProfile.dispatchDistrict?.name ?? "Not set"}
                {vendor.supplierProfile.dispatchPincode
                  ? ` · ${vendor.supplierProfile.dispatchPincode}`
                  : ""}
              </dd>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
              <dt className="text-[11px] uppercase tracking-wide text-slate-500">Legacy Region</dt>
              <dd className="mt-0.5 text-sm font-semibold text-slate-900">
                {vendor.supplierProfile.region || "—"}
              </dd>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
              <dt className="text-[11px] uppercase tracking-wide text-slate-500">Default Freight Rate</dt>
              <dd className="mt-0.5 text-sm font-semibold text-slate-900">
                {vendor.supplierProfile.defaultFreightPerKmPerMt != null
                  ? `₹${Number(vendor.supplierProfile.defaultFreightPerKmPerMt)}/km/MT`
                  : "Not configured"}
              </dd>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
              <dt className="text-[11px] uppercase tracking-wide text-slate-500">Covered Districts</dt>
              <dd className="mt-0.5 text-sm font-semibold text-slate-900">
                {vendor.supplierProfile.servesAllDistricts
                  ? "All Districts"
                  : (vendor.supplierProfile.serviceAreas?.length ?? 0)}
              </dd>
            </div>
          </dl>

          {vendor.supplierProfile.serviceAreas && vendor.supplierProfile.serviceAreas.length > 0 ? (
            <div className="mt-4 overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-3 py-2 font-medium">District</th>
                    <th className="px-3 py-2 font-medium">State</th>
                    <th className="px-3 py-2 font-medium">Freight Override (₹/km/MT)</th>
                    <th className="px-3 py-2 font-medium">Est. Lead Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {vendor.supplierProfile.serviceAreas.map((area) => (
                    <tr key={area.id}>
                      <td className="px-3 py-2 font-medium text-slate-800">{area.district.name}</td>
                      <td className="px-3 py-2 text-slate-600">{area.district.state.name}</td>
                      <td className="px-3 py-2 text-slate-700">
                        {area.freightPerKmPerMt != null
                          ? `₹${Number(area.freightPerKmPerMt)}/km/MT`
                          : "Uses default"}
                      </td>
                      <td className="px-3 py-2 text-slate-700">
                        {area.estimatedDeliveryDays != null
                          ? `${area.estimatedDeliveryDays} day${area.estimatedDeliveryDays === 1 ? "" : "s"}`
                          : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="mt-3 text-xs text-slate-500">
              No structured service districts configured yet.
            </p>
          )}
        </section>
      ) : null}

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