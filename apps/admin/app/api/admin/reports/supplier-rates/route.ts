import { proxyAdminReportRequest } from "@/lib/invoice-export-proxy";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const format = url.searchParams.get("format")?.toLowerCase() === "pdf" ? "pdf" : "csv";

  return proxyAdminReportRequest(request, {
    previewPath: "/admin/reports/supplier-rates/preview",
    exportPath: "/admin/reports/supplier-rates/export",
    defaultContentType: format === "pdf" ? "application/pdf" : "text/csv; charset=utf-8",
    fallbackFilename: `supplier-rates-report.${format}`,
    errorLabel: "Failed to export supplier rates report",
  });
}

