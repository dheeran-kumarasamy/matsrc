// Unit conversion helpers for the AI Sourcing Assistant.
//
// Real catalogue listings for steel/TMT are priced per Metric Tonne ("MT"),
// whereas buyers frequently ask in kilograms ("100kg", "500kg") or tonnes
// ("2 tonnes"). Converting deterministically here keeps landed-cost math and
// cart/order quantities truthful (e.g. 100 kg -> 0.1 MT instead of 100 MT).
//
// Incompatible units (e.g. "bags" vs "MT") are NEVER silently converted.

import type { SourcingUnit } from "./types";

export type UnitConversionResult = {
  /** Quantity expressed in the listing's unit (rounded to 3 decimal places). */
  quantity: number;
  /** True when the requested unit differed in scale from the listing unit (e.g. kg -> MT). */
  converted: boolean;
  /** Human-readable disclosure string when converted or mismatched, else null. */
  note: string | null;
  /** True when the units cannot be converted to each other. */
  incompatible: boolean;
};

type CanonicalFamily = "mass_mt" | "mass_kg" | "bags" | "count" | "area_sqm" | "vol_cft" | "vol_brass" | "vol_litre";

const UNIT_FAMILY_MAP: Record<string, CanonicalFamily> = {
  mt: "mass_mt",
  tonne: "mass_mt",
  tonnes: "mass_mt",
  ton: "mass_mt",
  tons: "mass_mt",
  "metric ton": "mass_mt",
  "metric tons": "mass_mt",
  "metric tonne": "mass_mt",
  "metric tonnes": "mass_mt",
  kg: "mass_kg",
  kgs: "mass_kg",
  kilogram: "mass_kg",
  kilograms: "mass_kg",
  bag: "bags",
  bags: "bags",
  sack: "bags",
  sacks: "bags",
  no: "count",
  nos: "count",
  pc: "count",
  pcs: "count",
  piece: "count",
  pieces: "count",
  unit: "count",
  units: "count",
  sqm: "area_sqm",
  "sq m": "area_sqm",
  cft: "vol_cft",
  brass: "vol_brass",
  l: "vol_litre",
  ltr: "vol_litre",
  litre: "vol_litre",
  litres: "vol_litre",
  liter: "vol_litre",
  liters: "vol_litre",
};

function roundQty(value: number): number {
  return Math.round((value + Number.EPSILON) * 1000) / 1000;
}

function normalizeUnitKey(unit: string | null | undefined): string {
  return (unit ?? "").trim().toLowerCase().replace(/\./g, "");
}

function formatQty(value: number): string {
  return value.toLocaleString("en-IN", { maximumFractionDigits: 3 });
}

/**
 * Converts a buyer-requested quantity into a supplier listing's pricing unit.
 * Safely passes through identical/equivalent units (e.g. `tonnes` <-> `MT`),
 * converts mass units (`kg` <-> `MT` / `tonnes`), and flags incompatible pairs
 * without ever guessing a factor.
 */
export function convertQuantityToListingUnit(
  requestedQuantity: number | null,
  requestedUnit: SourcingUnit | string | null,
  listingUnit: string | null
): UnitConversionResult {
  if (requestedQuantity === null || !Number.isFinite(requestedQuantity) || requestedQuantity <= 0) {
    return { quantity: 0, converted: false, note: null, incompatible: false };
  }

  const reqKey = normalizeUnitKey(requestedUnit);
  const listKey = normalizeUnitKey(listingUnit);
  const reqFamily = UNIT_FAMILY_MAP[reqKey];
  const listFamily = UNIT_FAMILY_MAP[listKey];

  if (!reqFamily || !listFamily || reqFamily === listFamily) {
    return {
      quantity: roundQty(requestedQuantity),
      converted: false,
      note: null,
      incompatible: false,
    };
  }

  // kg -> MT / tonnes
  if (reqFamily === "mass_kg" && listFamily === "mass_mt") {
    const convertedQty = roundQty(requestedQuantity / 1000);
    return {
      quantity: convertedQty,
      converted: true,
      note: `${formatQty(requestedQuantity)} ${requestedUnit} = ${formatQty(convertedQty)} ${listingUnit}`,
      incompatible: false,
    };
  }

  // MT / tonnes -> kg
  if (reqFamily === "mass_mt" && listFamily === "mass_kg") {
    const convertedQty = roundQty(requestedQuantity * 1000);
    return {
      quantity: convertedQty,
      converted: true,
      note: `${formatQty(requestedQuantity)} ${requestedUnit} = ${formatQty(convertedQty)} ${listingUnit}`,
      incompatible: false,
    };
  }

  return {
    quantity: roundQty(requestedQuantity),
    converted: false,
    note: `Unit mismatch: requested ${requestedUnit}, supplier prices in ${listingUnit}`,
    incompatible: true,
  };
}

