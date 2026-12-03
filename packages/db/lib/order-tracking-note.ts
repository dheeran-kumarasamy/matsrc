// packages/db/lib/order-tracking-note.ts
//
// Shared helper for formatting/sanitizing OrderTracking.note values across
// Buyer (apps/web), Supplier (apps/supplier), and API (apps/api) endpoints.

const QUOTATION_UNIT_PRICE_SUFFIX_RE = /\s*\(₹\s*[0-9,]+(?:\.[0-9]+)?\/unit\)\s*$/i;

/**
 * Strips legacy per-unit rate suffixes such as "(₹78500/unit)" from
 * quotation confirmation/switch tracking notes so order-level timelines never
 * imply the first item's unit price applies to the whole order.
 */
export function sanitizeOrderTrackingNote(note: string | null | undefined): string | null {
  if (note == null) return null;
  const trimmed = note.trim();
  if (!trimmed) return null;
  if (/^Buyer (?:confirmed|switched) quotation (?:from|to|for) /i.test(trimmed)) {
    return trimmed.replace(QUOTATION_UNIT_PRICE_SUFFIX_RE, "").trim();
  }
  return trimmed;
}
