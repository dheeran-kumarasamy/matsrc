export const dynamic = "force-dynamic";

import { requireSupplierSession } from "@/lib/supplier-session";
import { getKycOnboardingData } from "@/lib/supplier-data";
import { OnboardingForm } from "@/components/supplier/OnboardingForm";

export default async function SupplierOnboardingPage() {
  const { email } = await requireSupplierSession();

  const data = await getKycOnboardingData(email);

  return <OnboardingForm initial={data} />;
}
