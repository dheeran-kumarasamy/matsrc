import { requireSupplierSession } from "@/lib/supplier-session";
import { SupplierHeader } from "@/components/supplier/SupplierHeader";
import { SupplierNav } from "@/components/supplier/SupplierNav";

export default async function SupplierLayout({ children }: { children: React.ReactNode }) {
  const { user } = await requireSupplierSession();

  const kycStatus = user.kycStatus;
  const displayName = user.supplierProfile?.companyName || user.name || user.email;

  return (
    <div className="min-h-screen">
      <SupplierHeader kycStatus={kycStatus} displayName={displayName} />
      <div className="mx-auto grid w-full max-w-[1260px] gap-6 px-4 py-8 sm:px-6 lg:grid-cols-[220px_1fr] lg:px-8">
        <SupplierNav />
        <main className="min-w-0">{children}</main>
      </div>
    </div>
  );
}