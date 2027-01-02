import { requireAdminAccess } from "@/lib/rbac";
import { AdminReportsPortal } from "@/components/admin/AdminReportsPortal";

export const dynamic = "force-dynamic";

export default async function AdminReportsPage() {
  await requireAdminAccess();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-slate-950">Reports &amp; Exports</h1>
        <p className="mt-1 text-sm text-slate-500">
          Download product-wise supplier rates, final buyer-delivered rates, or per-order margin reports with and without GST (CSV/PDF) with optional buyer/supplier masking, or bulk-export buyer and supplier-uploaded invoices as ZIP archives.
        </p>
      </div>

      <AdminReportsPortal />
    </div>
  );
}
