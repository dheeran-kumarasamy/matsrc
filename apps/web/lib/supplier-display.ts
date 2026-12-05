// Central single source of truth for supplier display naming across the web app.
// Backed by @matsrc/db's supplier-display helper so buyer-facing portals, API
// routes, and exports share one deterministic masking convention.

import { HIDE_SUPPLIER_NAMES, createSupplierAnonymizer } from "@matsrc/db";

export { HIDE_SUPPLIER_NAMES, createSupplierAnonymizer };

const defaultAnonymizer = createSupplierAnonymizer();

/**
 * Returns anonymized supplier display name ("Supplier 1", "Supplier 2", etc.)
 * if HIDE_SUPPLIER_NAMES is true, or the real supplier name if HIDE_SUPPLIER_NAMES is false.
 */
export function getSupplierDisplayName(
  supplierName?: string | null,
  supplierId?: string | null,
  fallbackIndex?: number
): string {
  return defaultAnonymizer.getLabel(supplierName, supplierId, fallbackIndex);
}
