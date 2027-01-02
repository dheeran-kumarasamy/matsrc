export const dynamic = "force-dynamic";

import { requireSupplierSession } from "@/lib/supplier-session";
import { ProfileForm } from "@/components/supplier/ProfileForm";
import { KycStatusPanel } from "@/components/supplier/KycStatusPanel";
import { SupplierRatingsPanel } from "@/components/supplier/SupplierRatingsPanel";
import { getSupplierProfileData, getSupplierRatingsSummaryData } from "@/lib/supplier-data";

export default async function SupplierProfilePage() {
  const { email } = await requireSupplierSession();
  const [{ profile, kycItems, availableDistricts }, ratingsSummary] = await Promise.all([
    getSupplierProfileData(email),
    getSupplierRatingsSummaryData(email),
  ]);

  return (
    <div className="space-y-6">
      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <ProfileForm initial={profile} availableDistricts={availableDistricts} />

        <KycStatusPanel items={kycItems} />
      </div>

      <SupplierRatingsPanel data={ratingsSummary} />
    </div>
  );
}