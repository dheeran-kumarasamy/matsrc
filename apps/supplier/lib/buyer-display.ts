// Central single source of truth for buyer/builder display naming across the
// supplier portal. From a supplier's perspective, Buildohub is always the
// commercial buyer — neither real buyer names nor "Buyer 1 / Buyer 2" labels
// are shown.

export const HIDE_BUYER_NAMES = true;
export const SUPPLIER_PORTAL_BUYER_NAME = "Buildohub";

/**
 * Returns "Buildohub" when HIDE_BUYER_NAMES is true, or the real buyer name
 * if HIDE_BUYER_NAMES is false.
 */
export function getBuyerDisplayName(
  buyerName?: string | null,
  _buyerId?: string | null,
  _fallbackIndex?: number
): string {
  if (!HIDE_BUYER_NAMES) {
    return buyerName?.trim() || "Buyer";
  }
  return SUPPLIER_PORTAL_BUYER_NAME;
}
