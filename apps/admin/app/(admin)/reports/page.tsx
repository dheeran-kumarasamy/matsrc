import { requireAdminAccess } from "@/lib/rbac";
import { AdminInvoiceExportConsole } from "@/components/admin/AdminInvoiceExportConsole";

export const dynamic = "force-dynamic";

export default async function AdminReportsPage() {
  await requireAdminAccess();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-slate-950">Reports &amp; Bulk Invoice Exports</h1>
        <p className="mt-1 text-sm text-slate-500">
          Filter and download generated BuildOHub buyer invoices or original supplier-uploaded invoices as ZIP archives.
        </p>
      </div>

      <AdminInvoiceExportConsole />
    </div>
  );
}
