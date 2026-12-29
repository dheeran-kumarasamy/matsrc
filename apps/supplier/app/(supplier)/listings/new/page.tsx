import Link from "next/link";
import { requireSupplierSession } from "@/lib/supplier-session";
import { ListingForm } from "@/components/supplier/ListingForm";

export default async function NewListingPage() {
  const { user } = await requireSupplierSession();
  if (user.kycStatus !== "APPROVED") {
    return (
      <section className="panel space-y-3 p-6">
        <h3 className="text-xl font-extrabold text-slate-900">Admin approval required</h3>
        <p className="text-sm text-slate-600">
          You cannot create product listings until Admin approves your vendor account.
        </p>
        <Link href="/onboarding" className="inline-block rounded-lg bg-blue-700 px-4 py-2 text-sm font-bold text-white">
          Go to Onboarding &amp; KYC
        </Link>
      </section>
    );
  }
  return <ListingForm mode="create" />;
}