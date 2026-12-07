import { proxyAdminBulkExport } from "@/lib/invoice-export-proxy";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return proxyAdminBulkExport(request, "/admin/supplier-invoices/bulk-export", "buildohub-supplier-invoices.zip");
}
