"use client";

import { useState } from "react";
import { AdminInvoiceExportConsole } from "@/components/admin/AdminInvoiceExportConsole";
import { AdminOrderMarginReport } from "@/components/admin/AdminOrderMarginReport";
import { AdminSupplierRatesReport } from "@/components/admin/AdminSupplierRatesReport";

export function AdminReportsPortal() {
  const [section, setSection] = useState<"rates" | "buyer-delivered" | "margins" | "invoices">("rates");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setSection("rates")}
          className={`rounded-lg px-4 py-2 text-xs font-bold transition ${
            section === "rates"
              ? "bg-slate-900 text-white"
              : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
          }`}
        >
          Supplier Rates Report (CSV &amp; PDF)
        </button>
        <button
          type="button"
          onClick={() => setSection("buyer-delivered")}
          className={`rounded-lg px-4 py-2 text-xs font-bold transition ${
            section === "buyer-delivered"
              ? "bg-slate-900 text-white"
              : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
          }`}
        >
          Buyer Delivered Rates (CSV &amp; PDF)
        </button>
        <button
          type="button"
          onClick={() => setSection("margins")}
          className={`rounded-lg px-4 py-2 text-xs font-bold transition ${
            section === "margins"
              ? "bg-slate-900 text-white"
              : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
          }`}
        >
          Order Margins (CSV &amp; PDF)
        </button>
        <button
          type="button"
          onClick={() => setSection("invoices")}
          className={`rounded-lg px-4 py-2 text-xs font-bold transition ${
            section === "invoices"
              ? "bg-slate-900 text-white"
              : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
          }`}
        >
          Bulk Invoice Exports (ZIP)
        </button>
      </div>

      {section === "rates" ? (
        <AdminSupplierRatesReport key="supplier" mode="supplier" />
      ) : section === "buyer-delivered" ? (
        <AdminSupplierRatesReport key="buyer-delivered" mode="buyer-delivered" />
      ) : section === "margins" ? (
        <AdminOrderMarginReport />
      ) : (
        <AdminInvoiceExportConsole />
      )}
    </div>
  );
}

