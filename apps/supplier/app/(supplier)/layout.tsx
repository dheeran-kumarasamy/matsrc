import Link from "next/link";
import { requireSupplierSession } from "@/lib/supplier-session";
import { SupplierHeader } from "@/components/supplier/SupplierHeader";
import { SupplierNav } from "@/components/supplier/SupplierNav";

export default async function SupplierLayout({ children }: { children: React.ReactNode }) {
  const { user } = await requireSupplierSession();

  const kycStatus = user.kycStatus;
  const displayName = user.supplierProfile?.companyName || user.name || user.email;
  const isApproved = kycStatus === "APPROVED";

  return (
    <div className="min-h-screen">
      <SupplierHeader kycStatus={kycStatus} displayName={displayName} />
      <div className="mx-auto grid w-full max-w-[1260px] gap-6 px-4 py-8 sm:px-6 lg:grid-cols-[220px_1fr] lg:px-8">
        <SupplierNav />
        <main className="min-w-0 space-y-4">
          {!isApproved ? (
            <div
              role="alert"
              className={`rounded-xl border px-4 py-3 text-sm ${
                kycStatus === "REJECTED"
                  ? "border-red-200 bg-red-50 text-red-900"
                  : "border-amber-200 bg-amber-50 text-amber-900"
              }`}
            >
              <p className="font-semibold">
                {kycStatus === "REJECTED"
                  ? "Vendor approval rejected by Admin"
                  : "Vendor account pending Admin approval"}
              </p>
              <p className="mt-1 text-xs opacity-90">
                Your products are inactive and you cannot list products, receive RFQs, or accept new orders until Admin approves your account. Any already-issued purchase orders and invoices can still be completed.{" "}
                <Link href="/onboarding" className="font-semibold underline">
                  Review onboarding &amp; KYC
                </Link>
              </p>
            </div>
          ) : null}
          {children}
        </main>
      </div>
    </div>
  );
}