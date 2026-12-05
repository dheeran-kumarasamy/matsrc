import { HIDE_SUPPLIER_NAMES } from "@matsrc/db";

// Simple env-based feature flag for the Live Market Prices report's supplier
// display-name visibility. Live Market Prices must NEVER expose real supplier
// names when HIDE_SUPPLIER_NAMES is enabled.
export function shouldShowSupplierNames(): boolean {
  if (HIDE_SUPPLIER_NAMES) {
    return false;
  }
  const raw = process.env.LIVE_MARKET_PRICES_SHOW_SUPPLIER_NAMES;
  if (raw === undefined) {
    return false;
  }
  return raw.trim().toLowerCase() === "true" || raw.trim() === "1";
}
