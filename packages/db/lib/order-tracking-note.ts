// packages/db/lib/order-tracking-note.ts
//
// Shared helper for formatting/sanitizing OrderTracking.note values across
// Buyer (apps/web), Supplier (apps/supplier), and API (apps/api) endpoints.

import { HIDE_SUPPLIER_NAMES } from "./supplier-display";

const QUOTATION_UNIT_PRICE_SUFFIX_RE = /\s*\(₹\s*[0-9,]+(?:\.[0-9]+)?\/unit\)\s*$/i;
const QUOTATION_FROM_SUPPLIER_RE = /^Buyer confirmed quotation from .+$/i;
const QUOTATION_TO_SUPPLIER_RE = /^Buyer switched quotation to .+$/i;

/**
 * Strips legacy per-unit rate suffixes such as "(₹78500/unit)" and hides real
 * supplier company names from quotation confirmation/switch tracking notes so
 * buyer timelines never reveal which supplier won/switched or imply a single-item
 * price applies to the whole order.
 */
export function sanitizeOrderTrackingNote(note: string | null | undefined): string | null {
  if (note == null) return null;
  const trimmed = note.trim();
  if (!trimmed) return null;
  if (/^Buyer (?:confirmed|switched) quotation (?:from|to|for) /i.test(trimmed)) {
    const withoutUnitPrice = trimmed.replace(QUOTATION_UNIT_PRICE_SUFFIX_RE, "").trim();
    if (HIDE_SUPPLIER_NAMES) {
      if (QUOTATION_FROM_SUPPLIER_RE.test(withoutUnitPrice)) {
        return "Buyer confirmed quotation";
      }
      if (QUOTATION_TO_SUPPLIER_RE.test(withoutUnitPrice)) {
        return "Buyer switched quotation";
      }
    }
    return withoutUnitPrice;
  }
  return trimmed;
}
