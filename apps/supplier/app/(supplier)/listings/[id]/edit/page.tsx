import Link from "next/link";
import { requireSupplierSession } from "@/lib/supplier-session";
import { ListingForm } from "@/components/supplier/ListingForm";
import { getSupplierListingById } from "@/lib/supplier-data";

type Props = {
  params: { id: string };
};

export default async function EditListingPage({ params }: Props) {
  const { email, user } = await requireSupplierSession();
  if (user.kycStatus !== "APPROVED") {
    return (
      <section className="panel space-y-3 p-6">
        <h3 className="text-xl font-extrabold text-slate-900">Admin approval required</h3>
        <p className="text-sm text-slate-600">
          You cannot edit or reactivate product listings until Admin approves your vendor account.
        </p>
        <Link href="/onboarding" className="inline-block rounded-lg bg-blue-700 px-4 py-2 text-sm font-bold text-white">
          Go to Onboarding &amp; KYC
        </Link>
      </section>
    );
  }
  const listing = await getSupplierListingById(params.id, email);

  if (!listing) {
    return <div className="panel p-5 text-sm text-slate-600">Listing not found for this supplier.</div>;
  }

  return (
    <ListingForm
      mode="edit"
      listingId={params.id}
      initial={listing}
    />
  );
}