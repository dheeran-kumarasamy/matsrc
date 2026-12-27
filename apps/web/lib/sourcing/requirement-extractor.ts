// Deterministic, rule-based sourcing-requirement extractor.
//
// ROLE (important): this is NOT a replacement for the LLM. Natural-language
// understanding is the LLM's job (§23). This module exists for exactly two
// reasons, both mandated by the spec:
//
//   1. §24 "AI/API failure — the application must remain usable". When no AI
//      provider is configured or the provider call fails, the assistant still
//      makes forward progress on the common, well-formed phrasings instead of
//      returning a dead end.
//   2. §25 requirement-extraction tests need a deterministic assertion target
//      that doesn't hit a paid external API in CI.
//
// It is deliberately CONSERVATIVE: it only extracts what it can see literally
// in the text. Anything it cannot find stays null, which produces an honest
// clarification question. It never infers a brand, never invents a spec and
// never assumes a quantity.

import { mergeRequirements, syncRequirementItems, validateRequirement } from "./requirement-schema";
import {
  EMPTY_REQUIREMENT,
  REQUIRED_REQUIREMENT_FIELDS,
  type RequiredRequirementField,
  type SourcingRequirement,
  type SourcingRequirementItem,
} from "./types";

/** Standard TMT rebar diameters (mm) used when a buyer writes bare sizes like "8mm 100kg and 10mm 500kg". */
const REBAR_DIAMETERS_MM = new Set(["6", "8", "10", "12", "16", "20", "25", "28", "32", "36", "40"]);

/**
 * Known material families and the phrases that indicate them. Ordered
 * longest-phrase-first at match time so "tmt steel" wins over "steel".
 *
 * Kept intentionally small and construction-specific — these are material
 * FAMILIES for requirement extraction only. Actual catalogue matching is done
 * against real Product/Category rows by product-search.ts; nothing here
 * asserts that a material exists in the catalogue.
 */
const MATERIAL_PATTERNS: Array<{ material: string; phrases: string[] }> = [
  {
    material: "TMT steel",
    phrases: [
      "tmt steel",
      "tmt bar",
      "tmt bars",
      "tmt rod",
      "tmt rods",
      "tmt",
      "rebar",
      "steel rod",
      "steel rods",
      "steel bar",
      "steel bars",
      "reinforcement steel",
      "steel",
      "rod",
      "rods",
      "bar",
      "bars",
    ],
  },
  { material: "Cement", phrases: ["cement", "opc", "ppc", "psc"] },
  { material: "AAC blocks", phrases: ["aac block", "aac blocks", "aac"] },
  { material: "Concrete blocks", phrases: ["concrete block", "concrete blocks", "solid block", "solid blocks", "hollow block", "hollow blocks"] },
  { material: "Bricks", phrases: ["brick", "bricks", "red brick", "red bricks", "fly ash brick", "fly ash bricks"] },
  { material: "M-Sand", phrases: ["m sand", "m-sand", "manufactured sand"] },
  { material: "P-Sand", phrases: ["p sand", "p-sand", "plastering sand"] },
  { material: "River sand", phrases: ["river sand"] },
  { material: "Sand", phrases: ["sand"] },
  { material: "Aggregate", phrases: ["aggregate", "aggregates", "jelly", "blue metal", "metal jelly"] },
  { material: "RMC", phrases: ["ready mix concrete", "ready-mix concrete", "rmc"] },
  { material: "Tiles", phrases: ["tile", "tiles", "vitrified tile", "vitrified tiles"] },
  { material: "Paint", phrases: ["paint", "primer", "emulsion"] },
  { material: "Plywood", phrases: ["plywood", "ply board", "ply"] },
  { material: "Pipes", phrases: ["pvc pipe", "pvc pipes", "cpvc pipe", "cpvc pipes", "pipe", "pipes"] },
];

/**
 * Cement product types. These are *specifications*, not materials — "PPC
 * cement" yields material=Cement, specification=PPC.
 */
const CEMENT_TYPES = ["ppc", "opc", "psc", "opc 53", "opc 43", "opc53", "opc43"];

/** Steel grade specs, e.g. Fe500D. */
const STEEL_GRADE_PATTERN = /\bfe\s?-?\s?(415|500|550)\s?(d|s)?\b/i;

/** Size spec, e.g. "12mm", "12 mm", "12 millimeter", "8 mm". */
const SIZE_PATTERN = /\b(\d{1,3}(?:\.\d+)?)\s*(mm|millimeter|millimetre|millimeters|millimetres|cm|inch|inches|")\b/i;

/**
 * Quantity + unit, e.g. "500 bags", "20 tonnes", "10,000 AAC blocks",
 * "1200 sq m". The unit alternatives are ordered longest-first so
 * "metric tons" is not partially matched as "metric".
 */
const QUANTITY_PATTERN = new RegExp(
  String.raw`\b(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*` +
    String.raw`(metric tonnes|metric tonne|metric tons|metric ton|square metres|square meters|square metre|square meter|cubic feet|cubic foot|` +
    String.raw`tonnes|tonne|tons|ton|bags|bag|sacks|sack|kgs|kg|kilograms|kilogram|pcs|pc|pieces|piece|nos|no|units|unit|` +
    String.raw`sqm|sq m|cft|brass|litres|litre|liters|liter|ltr)\b`,
  "i"
);

/** Bare quantity followed by a material noun that implies a countable unit. */
const COUNTABLE_MATERIALS = ["block", "blocks", "brick", "bricks", "tile", "tiles", "pipe", "pipes", "sheet", "sheets"];

/** Phrases that explicitly request delivery. */
const DELIVERY_PHRASES = ["deliver", "delivered", "delivery", "to site", "at site", "shipped", "transport"];

/** Phrases that explicitly decline delivery (self pickup). */
const PICKUP_PHRASES = ["pickup", "pick up", "ex-works", "ex works", "self collect", "self-collect", "collect myself"];

function normalizeText(input: string): string {
  return input.toLowerCase().replace(/\s+/g, " ").trim();
}

function extractMaterial(lower: string): string | null {
  let best: { material: string; length: number } | null = null;
  for (const entry of MATERIAL_PATTERNS) {
    for (const phrase of entry.phrases) {
      if (!new RegExp(`\\b${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(lower)) continue;
      if (!best || phrase.length > best.length) {
        best = { material: entry.material, length: phrase.length };
      }
    }
  }
  return best?.material ?? null;
}

/**
 * Extracts the product specification: a size (12mm), a steel grade (Fe500D)
 * or a cement type (PPC). Returns the size+grade combined when both are
 * present, since both are needed to identify the SKU.
 */
function extractSpecification(lower: string, material: string | null): string | null {
  const parts: string[] = [];

  const size = lower.match(SIZE_PATTERN);
  if (size) {
    const value = size[1];
    const rawUnit = size[2].toLowerCase();
    // Normalize every millimetre spelling to "mm" so "12 millimeter steel rod"
    // and "12mm TMT" produce the identical specification string (§25 synonym
    // requirement).
    const unit = rawUnit.startsWith("milli") ? "mm" : rawUnit === '"' || rawUnit.startsWith("inch") ? "inch" : rawUnit;
    parts.push(`${value}${unit === "inch" ? " inch" : unit}`);
  }

  const grade = lower.match(STEEL_GRADE_PATTERN);
  if (grade) {
    parts.push(`Fe${grade[1]}${grade[2] ? grade[2].toUpperCase() : ""}`);
  }

  if (material === "Cement") {
    for (const type of CEMENT_TYPES) {
      if (new RegExp(`\\b${type}\\b`).test(lower)) {
        parts.push(type.toUpperCase().replace(/\s+/g, " "));
        break;
      }
    }
  }

  if (parts.length === 0) return null;
  return parts.join(" ");
}

function extractQuantityAndUnit(lower: string): { quantity: string | null; unit: string | null } {
  const explicit = lower.match(QUANTITY_PATTERN);
  if (explicit) {
    return { quantity: explicit[1], unit: explicit[2] };
  }

  // "10,000 AAC blocks" / "5000 bricks" — a countable material noun implies
  // pieces. Only applied when the noun is unambiguously countable.
  const countable = lower.match(
    new RegExp(String.raw`\b(\d{1,3}(?:,\d{3})+|\d+)\s+(?:[a-z-]+\s+){0,2}(${COUNTABLE_MATERIALS.join("|")})\b`)
  );
  if (countable) {
    return { quantity: countable[1], unit: "nos" };
  }

  return { quantity: null, unit: null };
}

/**
 * Extracts the delivery place name. Uses preposition anchors ("to", "near",
 * "at", "in") and reads the ORIGINAL-cased text so a proper noun keeps its
 * capitalisation ("Erode", not "erode").
 *
 * When `knownLocations` is supplied (real district/city names from the
 * platform), a candidate is only accepted if it appears in that list OR the
 * preposition anchor was explicit — this keeps "I need cement in bulk" from
 * being read as a place called "bulk".
 */
function extractLocation(original: string, knownLocations?: string[]): string | null {
  const known = (knownLocations ?? []).map((entry) => entry.toLowerCase());

  const anchored = original.match(
    /\b(?:delivered to|deliver to|delivery to|shipped to|to|near|around|at|in)\s+([A-Za-z][A-Za-z]+(?:\s+[A-Za-z][A-Za-z]+)?)/
  );
  if (anchored) {
    const candidate = anchored[1].replace(/[.,;!?]+$/, "").trim();
    const firstWord = candidate.split(" ")[0];
    const lowerFirst = firstWord.toLowerCase();
    const lowerCandidate = candidate.toLowerCase();
    // Reject anchors that captured a following clause/unit/timing word rather than a place.
    const STOPWORDS = [
      "i",
      "we",
      "my",
      "our",
      "the",
      "a",
      "an",
      "next",
      "tomorrow",
      "today",
      "delivery",
      "site",
      "bulk",
      "total",
      "stock",
      "each",
      "both",
      "all",
      "any",
      "kg",
      "kgs",
      "mt",
      "ton",
      "tons",
      "tonne",
      "tonnes",
      "bag",
      "bags",
      "mm",
    ];
    if (!STOPWORDS.includes(lowerFirst)) {
      // Exact match against knownLocations takes priority (preserves canonical casing e.g. "Coimbatore").
      const knownHit = (knownLocations ?? []).find((entry) => entry.toLowerCase() === lowerCandidate);
      if (knownHit) return knownHit;
      const knownFirstHit = (knownLocations ?? []).find((entry) => entry.toLowerCase() === lowerFirst);
      if (knownFirstHit) return knownFirstHit;
      // Only trust an unknown multi-word/single-word place when it was capitalized like a proper noun
      // OR when no knownLocations list was provided (keeps "in bulk" / "in stock" from becoming locations).
      if (/^[A-Z]/.test(firstWord) || known.length === 0) {
        return firstWord.length < candidate.length && ["and", "for", "with", "tomorrow", "today", "next"].includes(candidate.split(" ")[1]?.toLowerCase() ?? "")
          ? firstWord
          : candidate;
      }
    }
  }

  // Fall back to a bare mention of a known location anywhere in the text (longest first so
  // "Coimbatore" doesn't get shadowed by a shorter token).
  const sortedKnown = [...(knownLocations ?? [])].sort((a, b) => b.length - a.length);
  for (const entry of sortedKnown) {
    if (!entry.trim()) continue;
    // Skip comma-joined multi-region entries like "Coimbatore, Tiruppur, Erode".
    if (entry.includes(",")) continue;
    if (new RegExp(`\\b${entry.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(original.toLowerCase())) {
      return entry;
    }
  }

  return null;
}

function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Resolves a relative date phrase against `now`.
 *
 * Returns BOTH the derived ISO date and the phrase the customer used. The
 * phrase is retained so the assistant can confirm rather than silently commit
 * the customer to a date it inferred ("next week" -> "I've taken this as
 * 2026-08-19 — is that right?"), which is the §2 "derived/confirmed date"
 * requirement.
 */
export function resolveRelativeDate(
  lower: string,
  now: Date
): { requiredDate: string | null; requiredDateText: string | null } {
  const explicitIso = lower.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (explicitIso) {
    return { requiredDate: explicitIso[1], requiredDateText: explicitIso[1] };
  }

  const addDays = (days: number) => {
    const next = new Date(now.getTime());
    next.setUTCDate(next.getUTCDate() + days);
    return toIsoDate(next);
  };

  if (/\btoday\b/.test(lower)) return { requiredDate: addDays(0), requiredDateText: "today" };
  if (/\btomorrow\b/.test(lower)) return { requiredDate: addDays(1), requiredDateText: "tomorrow" };
  if (/\bday after tomorrow\b/.test(lower)) {
    return { requiredDate: addDays(2), requiredDateText: "day after tomorrow" };
  }
  if (/\bthis week\b/.test(lower)) return { requiredDate: addDays(3), requiredDateText: "this week" };
  if (/\bnext week\b/.test(lower)) return { requiredDate: addDays(7), requiredDateText: "next week" };
  if (/\bnext month\b/.test(lower)) return { requiredDate: addDays(30), requiredDateText: "next month" };

  const inDays = lower.match(/\bin (\d{1,3}) days?\b/);
  if (inDays) {
    return { requiredDate: addDays(Number(inDays[1])), requiredDateText: `in ${inDays[1]} days` };
  }

  const inWeeks = lower.match(/\bin (\d{1,2}) weeks?\b/);
  if (inWeeks) {
    return {
      requiredDate: addDays(Number(inWeeks[1]) * 7),
      requiredDateText: `in ${inWeeks[1]} weeks`,
    };
  }

  if (/\burgent\b|\bimmediately\b|\basap\b/.test(lower)) {
    return { requiredDate: addDays(0), requiredDateText: "urgent" };
  }

  return { requiredDate: null, requiredDateText: null };
}

function extractDeliveryRequired(lower: string): boolean | null {
  if (PICKUP_PHRASES.some((phrase) => lower.includes(phrase))) return false;
  if (DELIVERY_PHRASES.some((phrase) => lower.includes(phrase))) return true;
  return null;
}

export type ExtractOptions = {
  /** Injected for deterministic tests; defaults to the real clock. */
  now?: Date;
  /** Real place names from the platform, used to validate a location guess. */
  knownLocations?: string[];
  /** Real brand names (Brand master data). A brand is NEVER guessed. */
  knownBrands?: string[];
};

/**
 * Extracts a brand ONLY by exact match against real Brand master-data names.
 * There is no heuristic brand detection: inventing a brand preference the
 * customer never expressed would corrupt the sourcing filter.
 */
function extractBrand(lower: string, knownBrands?: string[]): string | null {
  for (const brand of knownBrands ?? []) {
    const normalized = brand.toLowerCase().trim();
    if (!normalized) continue;
    if (new RegExp(`\\b${normalized.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(lower)) {
      return brand;
    }
  }
  return null;
}

function isBareRebarSizeSpec(spec: string | null): boolean {
  if (!spec) return false;
  const match = spec.toLowerCase().match(/\b(\d{1,3}(?:\.\d+)?)mm\b/);
  return Boolean(match && REBAR_DIAMETERS_MM.has(match[1]));
}

/**
 * Splits a single customer message into item clauses while leaving comma-formatted
 * thousands (e.g. "10,000") intact.
 */
function splitIntoItemClauses(original: string): string[] {
  return original
    .split(/(?:\s+(?:and|also|plus)\s+|(?<!\d),|,(?!\d)|[&;+\n]+)/i)
    .map((part) => part.replace(/^(?:i\s+(?:want|need)|we\s+(?:want|need)|looking\s+for|need|want|add|include|also\s+need|show\s+me|get\s+me|quote\s+for)\s+/i, "").trim())
    .filter(Boolean);
}

/** Removes trailing delivery-location/date phrases from a clause before parsing item specs. */
function stripDeliveryContext(clause: string, location: string | null): string {
  let cleaned = clause;
  if (location) {
    const escaped = location.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    cleaned = cleaned.replace(
      new RegExp(`\\b(?:delivered to|deliver to|delivery to|shipped to|to|near|around|at|in)\\s+${escaped}\\b`, "ig"),
      " "
    );
    cleaned = cleaned.replace(new RegExp(`\\b${escaped}\\b`, "ig"), " ");
  }
  return cleaned.replace(/\s+/g, " ").trim();
}

function itemMatchKey(item: Pick<SourcingRequirementItem, "material" | "specification">): string {
  return `${(item.material ?? "").toLowerCase()}::${(item.specification ?? "").toLowerCase()}`;
}

/**
 * Extracts one or more line items from a free-text prompt.
 *
 * Handles:
 *   - "i want 8mm steel 2 tonnes in coimbatore" -> [TMT steel 8mm, 2 tonnes]
 *   - "8mm 100kg and 10mm 500kg"                -> [TMT steel 8mm 100kg, TMT steel 10mm 500kg]
 *   - "2 tonnes 8mm and 10mm steel"             -> [TMT steel 8mm 2 tonnes, TMT steel 10mm 2 tonnes]
 *   - "500 bags PPC cement and 2t 12mm steel"   -> [Cement PPC 500 bags, TMT steel 12mm 2 tonnes]
 */
export function extractRequirementItemsDeterministic(
  input: string,
  options: ExtractOptions = {}
): SourcingRequirementItem[] {
  if (typeof input !== "string" || !input.trim()) return [];

  const original = input.trim();
  const location = extractLocation(original, options.knownLocations);
  const clauses = splitIntoItemClauses(original);
  const rawItems: Array<{
    material: string | null;
    specification: string | null;
    quantity: number | null;
    unit: SourcingRequirementItem["unit"];
    brand: string | null;
  }> = [];

  for (const clause of clauses) {
    const stripped = stripDeliveryContext(clause, location);
    if (!stripped) continue;
    const lower = normalizeText(stripped);
    const material = extractMaterial(lower);
    const specification = extractSpecification(lower, material);
    const { quantity, unit } = extractQuantityAndUnit(lower);
    const brand = extractBrand(lower, options.knownBrands);

    if (!material && !specification && quantity === null) continue;

    // Validate through validateRequirement so quantity/unit use the exact same rules.
    const normalized = validateRequirement({ material, specification, quantity, unit, brand });
    rawItems.push({
      material: normalized.material,
      specification: normalized.specification,
      quantity: normalized.quantity,
      unit: normalized.unit,
      brand: normalized.brand,
    });
  }

  if (rawItems.length === 0) return [];

  // Inherit shared material across clauses (e.g. "8mm steel 100kg and 10mm 500kg"
  // or "2 tonnes 8mm and 10mm steel").
  const sharedMaterial = rawItems.find((item) => item.material)?.material ?? null;
  const hasAnyNonRebarMaterial = rawItems.some((item) => item.material && item.material !== "TMT steel");

  // Drop noise-only clauses (e.g. a lone "coimbatore" or "deliver tomorrow" wouldn't appear,
  // but a stray quantity-less material clause like "steel" when siblings already carry material+spec).
  const enriched = rawItems
    .map((item) => {
      let material = item.material;
      if (!material && item.specification && sharedMaterial) {
        material = sharedMaterial;
      } else if (!material && isBareRebarSizeSpec(item.specification) && !hasAnyNonRebarMaterial) {
        // Honest domain-grounded inference: standard rebar diameters (6-40mm) with no conflicting
        // material refer to TMT steel in this steel procurement catalogue.
        material = "TMT steel";
      }
      return { ...item, material };
    })
    .filter((item, idx, list) => {
      if (list.length > 1 && item.specification === null && item.quantity === null && item.material === sharedMaterial) {
        return false;
      }
      return true;
    });

  // Deduplicate exact same (material, specification, brand) within one prompt — keeping latest non-null values.
  const deduped: SourcingRequirementItem[] = [];
  for (const item of enriched) {
    const existingIdx = deduped.findIndex(
      (prev) =>
        itemMatchKey(prev) === itemMatchKey(item) &&
        (prev.brand ?? "").toLowerCase() === (item.brand ?? "").toLowerCase()
    );
    if (existingIdx !== -1 && item.quantity !== null && deduped[existingIdx].quantity === null) {
      deduped[existingIdx] = { ...deduped[existingIdx], quantity: item.quantity, unit: item.unit ?? deduped[existingIdx].unit };
    } else if (existingIdx === -1) {
      deduped.push({
        id: `item-${deduped.length}`,
        material: item.material,
        specification: item.specification,
        quantity: item.quantity,
        unit: item.unit,
        brand: item.brand,
      });
    }
  }

  return deduped;
}

/**
 * Rule-based extraction of a sourcing requirement from free text.
 *
 * Always returns a schema-validated SourcingRequirement. Fields that could not
 * be found literally in the text are null — the caller turns those into the
 * minimum necessary clarification questions.
 */
export function extractRequirementDeterministic(
  input: string,
  options: ExtractOptions = {}
): SourcingRequirement {
  if (typeof input !== "string" || !input.trim()) {
    return { ...EMPTY_REQUIREMENT, constraints: [] };
  }

  const original = input.trim();
  const lower = normalizeText(original);
  const now = options.now ?? new Date();

  const items = extractRequirementItemsDeterministic(original, options);
  const firstItem = items[0] ?? null;

  const material = firstItem?.material ?? extractMaterial(lower);
  const { quantity: rawQty, unit: rawUnit } = extractQuantityAndUnit(lower);
  const { requiredDate, requiredDateText } = resolveRelativeDate(lower, now);

  return validateRequirement({
    material,
    specification: firstItem?.specification ?? extractSpecification(lower, material),
    quantity: firstItem?.quantity ?? rawQty,
    unit: firstItem?.unit ?? rawUnit,
    location: extractLocation(original, options.knownLocations),
    requiredDate,
    requiredDateText,
    brand: firstItem?.brand ?? extractBrand(lower, options.knownBrands),
    deliveryRequired: extractDeliveryRequired(lower),
    constraints: [],
    ...(items.length > 0 ? { items } : {}),
  });
}

function nextItemId(items: SourcingRequirementItem[]): string {
  const used = new Set(items.map((item) => item.id));
  let idx = items.length;
  while (used.has(`item-${idx}`)) idx += 1;
  return `item-${idx}`;
}

/**
 * Applies a conversational follow-up message onto an existing session requirement
 * without losing earlier line items. Handles:
 *   - "add 12mm 500kg" / "also need 10mm 2 tonnes"  -> appends item(s)
 *   - "remove 10mm" / "drop 10mm" / "delete 10mm"   -> removes matching item(s)
 *   - "change 8mm to 300kg" / "make 8mm 3 tonnes"   -> updates matching item
 *   - "any brand" / "all brands" / "no brand"       -> clears brand filter
 *   - "JSW" / "Vizag"                               -> sets brand filter without erasing items
 *   - "Coimbatore" / "deliver to Erode"             -> updates location, preserves items
 *   - "500kg" / "2 tonnes"                          -> fills missing qty/unit on existing item
 */
export function mergeFollowUpRequirement(
  existing: SourcingRequirement,
  message: string,
  options: ExtractOptions = {}
): { requirement: SourcingRequirement; editSummary: string | null } {
  const original = message.trim();
  const lower = normalizeText(original);
  const incoming = extractRequirementDeterministic(original, options);
  const existingItems: SourcingRequirementItem[] =
    existing.items && existing.items.length > 0
      ? existing.items.map((item) => ({ ...item }))
      : existing.material || existing.specification || existing.quantity !== null
        ? [
            {
              id: "item-0",
              material: existing.material,
              specification: existing.specification,
              quantity: existing.quantity,
              unit: existing.unit,
              brand: existing.brand,
            },
          ]
        : [];

  // 1. No prior items yet — just return the fresh extraction.
  if (existingItems.length === 0) {
    return { requirement: mergeRequirements(existing, incoming), editSummary: null };
  }

  // 2. "any brand" / "all brands" / "no brand" — clear brand filter across all items.
  if (/\b(any|all|no)\s+brands?\b|\birrespective of brand\b/i.test(lower)) {
    const cleared = existingItems.map((item) => ({ ...item, brand: null }));
    return {
      requirement: syncRequirementItems({
        ...existing,
        brand: null,
        items: cleared,
        location: incoming.location ?? existing.location,
      }),
      editSummary: "Cleared brand filter — showing all brands.",
    };
  }

  // 3. "remove / drop / delete / cancel <spec or material>"
  const removeMatch = lower.match(/\b(?:remove|drop|delete|without|exclude)\s+(.+)/i);
  if (removeMatch) {
    const target = extractSpecification(removeMatch[1], null) ?? removeMatch[1].trim();
    const targetNorm = target.toLowerCase().replace(/\s+/g, "");
    const remaining = existingItems.filter((item) => {
      const hay = `${item.specification ?? ""} ${item.material ?? ""} ${item.brand ?? ""}`
        .toLowerCase()
        .replace(/\s+/g, "");
      return !hay.includes(targetNorm);
    });
    if (remaining.length < existingItems.length) {
      return {
        requirement: syncRequirementItems({
          ...existing,
          location: incoming.location ?? existing.location,
          items: remaining,
        }),
        editSummary: remaining.length > 0 ? `Removed ${target}.` : `Removed ${target}. What material would you like to source now?`,
      };
    }
  }

  // 4. "add / also / include / plus ..." — append new items onto existingItems.
  if (/^(?:add|include|also(?:\s+need|\s+want|\s+add)?|plus|and\s+add)\b/i.test(lower)) {
    const added = extractRequirementItemsDeterministic(original, options);
    if (added.length > 0) {
      const nextItems = [...existingItems];
      for (const item of added) {
        const inheritedMaterial =
          item.material ?? existingItems[0]?.material ?? null;
        nextItems.push({
          ...item,
          id: nextItemId(nextItems),
          material: inheritedMaterial,
        });
      }
      return {
        requirement: syncRequirementItems({
          ...existing,
          location: incoming.location ?? existing.location,
          requiredDate: incoming.requiredDate ?? existing.requiredDate,
          requiredDateText: incoming.requiredDateText ?? existing.requiredDateText,
          deliveryRequired: incoming.deliveryRequired ?? existing.deliveryRequired,
          items: nextItems,
        }),
        editSummary: null,
      };
    }
  }

  // 5. "change / make / update <spec> to <qty/unit/brand>"
  if (/^(?:change|make|update|set|modify)\b/i.test(lower)) {
    const spec = extractSpecification(lower, null);
    const { quantity, unit } = extractQuantityAndUnit(lower);
    const brand = extractBrand(lower, options.knownBrands);
    const normalizedPatch = validateRequirement({ quantity, unit, brand });
    if (spec) {
      const targetIdx = existingItems.findIndex(
        (item) => (item.specification ?? "").toLowerCase().replace(/\s+/g, "") === spec.toLowerCase().replace(/\s+/g, "")
      );
      if (targetIdx !== -1) {
        const updated = [...existingItems];
        updated[targetIdx] = {
          ...updated[targetIdx],
          quantity: normalizedPatch.quantity ?? updated[targetIdx].quantity,
          unit: normalizedPatch.unit ?? updated[targetIdx].unit,
          brand: normalizedPatch.brand ?? updated[targetIdx].brand,
        };
        return {
          requirement: syncRequirementItems({
            ...existing,
            location: incoming.location ?? existing.location,
            items: updated,
          }),
          editSummary: null,
        };
      }
    } else if (existingItems.length === 1 && (normalizedPatch.quantity !== null || normalizedPatch.brand !== null)) {
      const updated = [
        {
          ...existingItems[0],
          quantity: normalizedPatch.quantity ?? existingItems[0].quantity,
          unit: normalizedPatch.unit ?? existingItems[0].unit,
          brand: normalizedPatch.brand ?? existingItems[0].brand,
        },
      ];
      return {
        requirement: syncRequirementItems({
          ...existing,
          location: incoming.location ?? existing.location,
          items: updated,
        }),
        editSummary: null,
      };
    }
  }

  // 6. Location-only follow-up (e.g. "Coimbatore" or "deliver to Erode").
  const hasNewItem = Boolean(incoming.items && incoming.items.length > 0);
  if (incoming.location && !hasNewItem && !incoming.brand) {
    return {
      requirement: syncRequirementItems({
        ...existing,
        location: incoming.location,
        deliveryRequired: incoming.deliveryRequired ?? existing.deliveryRequired,
        requiredDate: incoming.requiredDate ?? existing.requiredDate,
        requiredDateText: incoming.requiredDateText ?? existing.requiredDateText,
        items: existingItems,
      }),
      editSummary: null,
    };
  }

  // 7. Quantity-only follow-up (e.g. "2 tonnes", "500kg") — fill first item missing qty/unit,
  // or update single existing item.
  const onlyQty =
    incoming.quantity !== null &&
    !incoming.specification &&
    !incoming.material &&
    !incoming.brand;
  if (onlyQty) {
    const missingIdx = existingItems.findIndex((item) => item.quantity === null || !item.unit);
    const targetIdx = missingIdx !== -1 ? missingIdx : existingItems.length === 1 ? 0 : -1;
    if (targetIdx !== -1) {
      const updated = [...existingItems];
      updated[targetIdx] = {
        ...updated[targetIdx],
        quantity: incoming.quantity,
        unit: incoming.unit ?? updated[targetIdx].unit,
      };
      return {
        requirement: syncRequirementItems({
          ...existing,
          location: incoming.location ?? existing.location,
          items: updated,
        }),
        editSummary: null,
      };
    }
  }

  // 8. Brand-only follow-up (e.g. "JSW" or "Vizag").
  if (incoming.brand && !incoming.specification && incoming.quantity === null && !incoming.material) {
    const updated = existingItems.map((item) => ({ ...item, brand: incoming.brand }));
    return {
      requirement: syncRequirementItems({
        ...existing,
        brand: incoming.brand,
        location: incoming.location ?? existing.location,
        items: updated,
      }),
      editSummary: `Filtered options to brand: ${incoming.brand}.`,
    };
  }

  // 9. New complete item(s) specified in a follow-up turn: replace items, keep known location/date.
  if (hasNewItem && incoming.items) {
    return {
      requirement: syncRequirementItems({
        ...existing,
        ...incoming,
        location: incoming.location ?? existing.location,
        requiredDate: incoming.requiredDate ?? existing.requiredDate,
        requiredDateText: incoming.requiredDateText ?? existing.requiredDateText,
        deliveryRequired: incoming.deliveryRequired ?? existing.deliveryRequired,
        items: incoming.items,
      }),
      editSummary: null,
    };
  }

  return {
    requirement: syncRequirementItems({
      ...mergeRequirements(existing, incoming),
      items: existingItems,
    }),
    editSummary: null,
  };
}

/**
 * Returns the sourcing-critical fields that are still missing. Only fields in
 * REQUIRED_REQUIREMENT_FIELDS are ever reported, which is what enforces §2's
 * "ask follow-up questions ONLY when information necessary for sourcing is
 * missing".
 */
export function missingRequirementFields(
  requirement: SourcingRequirement
): RequiredRequirementField[] {
  return REQUIRED_REQUIREMENT_FIELDS.filter((field) => {
    const value = requirement[field];
    return value === null || value === undefined || value === "";
  });
}

/** True when the requirement has everything needed to start sourcing. */
export function isRequirementComplete(requirement: SourcingRequirement): boolean {
  return missingRequirementFields(requirement).length === 0;
}

/**
 * The single question to ask next, phrased per the §2 examples. Returns null
 * when nothing necessary is missing — the assistant must then proceed to
 * search rather than pad the conversation with optional questions.
 */
export function nextClarificationQuestion(requirement: SourcingRequirement): string | null {
  const missing = missingRequirementFields(requirement);
  if (missing.length === 0) return null;

  switch (missing[0]) {
    case "material":
      return "What material are you looking for?";
    case "quantity":
      return requirement.material
        ? `How much ${requirement.material.toLowerCase()} do you need?`
        : "What quantity do you need?";
    case "unit":
      return "What unit is that in (for example bags, tonnes or pieces)?";
    case "location":
      return "Where should this be delivered?";
    default:
      return null;
  }
}
