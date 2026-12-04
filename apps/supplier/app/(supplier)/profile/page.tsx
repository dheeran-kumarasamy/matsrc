export const dynamic = "force-dynamic";

import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { ProfileForm } from "@/components/supplier/ProfileForm";
import { KycStatusPanel } from "@/components/supplier/KycStatusPanel";
import { SupplierRatingsPanel } from "@/components/supplier/SupplierRatingsPanel";
import { getSupplierProfileData, getSupplierRatingsSummaryData } from "@/lib/supplier-data";

export default async function SupplierProfilePage() {
  const session = await auth();
  if (!session?.user?.email) redirect("/sign-in");
  const [{ profile, kycItems }, ratingsSummary] = await Promise.all([
    getSupplierProfileData(session.user.email),
    getSupplierRatingsSummaryData(session.user.email),
  ]);

  return (
    <div className="space-y-6">
      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <ProfileForm initial={profile} />

        <KycStatusPanel items={kycItems} />
      </div>

      <SupplierRatingsPanel data={ratingsSummary} />
    </div>
  );
}