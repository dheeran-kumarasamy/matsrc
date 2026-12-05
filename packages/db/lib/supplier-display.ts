// packages/db/lib/supplier-display.ts
//
// Central, framework-agnostic supplier anonymization helper shared across
// apps/web, apps/api, and packages/db. Whenever HIDE_SUPPLIER_NAMES is true,
// buyers must NEVER see real supplier company names, GSTINs, or contact details
// anywhere in the portal, exports, Tally XML, or notifications.

export const HIDE_SUPPLIER_NAMES = true;

export const ANONYMIZED_SUPPLIER_PATTERN = /^Supplier \d+$/i;

export type SupplierAnonymizer = {
  /**
   * Maps a supplier (keyed by supplierId first, falling back to supplierName)
   * deterministically to "Supplier 1", "Supplier 2", ... within this
   * request/report/order scope.
   */
  getLabel: (supplierName?: string | null, supplierId?: string | null, fallbackIndex?: number) => string;
  reset: () => void;
};

/**
 * Creates a request- or report-scoped supplier anonymizer so concurrent requests
 * never share/drift global numbering state and every occurrence of the same
 * supplierId within one response/export receives the exact same "Supplier N".
 */
export function createSupplierAnonymizer(): SupplierAnonymizer {
  const indexMap = new Map<string, number>();

  return {
    getLabel(supplierName?: string | null, supplierId?: string | null, fallbackIndex?: number): string {
      if (!HIDE_SUPPLIER_NAMES) {
        return supplierName?.trim() || "Supplier";
      }

      const trimmedName = (supplierName ?? "").trim();
      const key = (supplierId || trimmedName).trim();

      if (!key) {
        if (typeof fallbackIndex === "number" && Number.isFinite(fallbackIndex)) {
          return `Supplier ${fallbackIndex + 1}`;
        }
        return "Supplier 1";
      }

      if (!indexMap.has(key)) {
        indexMap.set(key, indexMap.size + 1);
      }

      return `Supplier ${indexMap.get(key)}`;
    },
    reset() {
      indexMap.clear();
    },
  };
}

/**
 * Extracts ONLY a destination pincode (from `site.pincode` or a 6-digit Indian
 * pincode inside `deliveryAddress`) so supplier-facing views, PDFs, and
 * WhatsApp alerts never expose site names or street addresses.
 */
export function resolveSitePincode(
  site?: { pincode?: string | null } | null,
  deliveryAddress?: string | null
): string | null {
  const explicit = site?.pincode?.trim();
  if (explicit) return explicit;
  const match = deliveryAddress?.match(/\b\d{6}\b/);
  return match ? match[0] : null;
}

