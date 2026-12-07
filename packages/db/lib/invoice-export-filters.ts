export const MAX_BULK_INVOICE_ZIP_COUNT = 200;

export type SupplierSettlementStatus =
  | "PAID"
  | "PARTIALLY_PAID"
  | "UNPAID"
  | "NOT_CONFIRMED";

const YYYY_MM_DD_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Parses a date string into an inclusive start-of-day boundary (IST +05:30 when
 * a calendar `YYYY-MM-DD` string is passed, matching Buildohub's `en-IN` date
 * convention). Returns `null` when empty or invalid.
 */
export function parseFilterDateStart(raw?: string | null): Date | null {
  const value = raw?.trim();
  if (!value) return null;
  const parsed = YYYY_MM_DD_RE.test(value)
    ? new Date(`${value}T00:00:00.000+05:30`)
    : new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Parses a date string into an inclusive end-of-day boundary (IST +05:30 when
 * a calendar `YYYY-MM-DD` string is passed). Returns `null` when empty or invalid.
 */
export function parseFilterDateEnd(raw?: string | null): Date | null {
  const value = raw?.trim();
  if (!value) return null;
  const parsed = YYYY_MM_DD_RE.test(value)
    ? new Date(`${value}T23:59:59.999+05:30`)
    : new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Computes supplier-invoice settlement classification identically to
 * `SupplierInvoicesService.serializePaymentSummary`.
 */
export function classifySupplierSettlementStatus(params: {
  invoiceStatus: string;
  confirmedTotalAmount: number | null;
  amountPaid: number;
  tolerance?: number;
}): SupplierSettlementStatus {
  const tolerance = params.tolerance ?? 0.01;
  if (params.invoiceStatus !== "CONFIRMED" || params.confirmedTotalAmount === null) {
    return "NOT_CONFIRMED";
  }
  if (params.amountPaid <= tolerance) {
    return "UNPAID";
  }
  if (params.confirmedTotalAmount - params.amountPaid <= tolerance) {
    return "PAID";
  }
  return "PARTIALLY_PAID";
}

export function formatZipDownloadDateTag(dateFrom?: string | null, dateTo?: string | null): string {
  const from = dateFrom?.trim();
  const to = dateTo?.trim();
  if (from && to) return `${from}_to_${to}`;
  if (from) return `from_${from}`;
  if (to) return `upto_${to}`;
  return "all_till_date";
}
