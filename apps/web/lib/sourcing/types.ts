// Shared types for the AI Sourcing Assistant (M12).
//
// Customer-facing positioning: "Tell us what material you need. Our AI
// Sourcing Assistant will help you find the best sourcing option."
//
// This module is intentionally type-only + pure-constant: every runtime
// module in lib/sourcing/* imports its shapes from here so the Json columns
// on SourcingSession/SourcingRecommendation have exactly one owning
// definition (see the schema comments on those models).
//
// HARD RULE reflected throughout these types: any field the platform may not
// actually have is `| null` and is accompanied by a `dataGaps` entry. A null
// must be surfaced to the customer as "I don't currently have verified data
// for this" — never coerced to 0 and never guessed by the LLM.

/** Units the assistant recognises, normalized to the platform's vocabulary. */
export type SourcingUnit =
  | "bags"
  | "tonnes"
  | "kg"
  | "pcs"
  | "sqm"
  | "cft"
  | "brass"
  | "litre"
  | "nos";

/**
 * One requested line item inside a sourcing request. Supports multi-product
 * prompts like "8mm 100kg and 10mm 500kg" without changing the database schema
 * (stored inside SourcingSession.requirementJson.items).
 */
export type SourcingRequirementItem = {
  /** Stable identifier within the session (e.g. "item-0", "item-1"). */
  id: string;
  material: string | null;
  specification: string | null;
  quantity: number | null;
  unit: SourcingUnit | null;
  brand: string | null;
  /** Product IDs matched on the latest search, used to group DB recommendations back to this item. */
  matchedProductIds?: string[];
};

/**
 * Structured sourcing requirement — the output of Capability A (§4) and the
 * validated shape stored in SourcingSession.requirementJson.
 */
export type SourcingRequirement = {
  /** Broad material family, e.g. "Cement", "TMT steel". */
  material: string | null;
  /** Product type / grade / spec, e.g. "PPC", "12mm", "Fe500D". */
  specification: string | null;
  quantity: number | null;
  unit: SourcingUnit | null;
  /** Free-text delivery place name as the customer said it, e.g. "Erode". */
  location: string | null;
  /** ISO date (yyyy-mm-dd) when resolvable, else null. */
  requiredDate: string | null;
  /** Relative phrase the customer used ("next week"), retained for disclosure. */
  requiredDateText: string | null;
  brand: string | null;
  deliveryRequired: boolean | null;
  /** Any other constraint the customer stated verbatim. */
  constraints: string[];
  /**
   * Line items when the request specifies one or more products (e.g.
   * "8mm 100kg and 10mm 500kg"). Scalar fields above mirror items[0] so
   * single-item callers remain 100% compatible.
   */
  items?: SourcingRequirementItem[];
};

export const EMPTY_REQUIREMENT: SourcingRequirement = {
  material: null,
  specification: null,
  quantity: null,
  unit: null,
  location: null,
  requiredDate: null,
  requiredDateText: null,
  brand: null,
  deliveryRequired: null,
  constraints: [],
};

/**
 * Fields that MUST be known before any supplier search runs. Anything not in
 * this list must never trigger a clarification question (§2: "Do not ask
 * unnecessary questions when sufficient information is already available").
 *
 * `brand` is deliberately excluded — a customer with no brand preference is a
 * complete requirement, not an incomplete one.
 */
export const REQUIRED_REQUIREMENT_FIELDS = [
  "material",
  "quantity",
  "unit",
  "location",
] as const;

export type RequiredRequirementField = (typeof REQUIRED_REQUIREMENT_FIELDS)[number];

/** A catalogue product the requirement was matched to. */
export type SourcingProductMatch = {
  /** Product.id (the supplier listing). */
  productId: string;
  /** CanonicalProduct.id when the listing is part of a cross-supplier group. */
  canonicalProductId: string | null;
  name: string;
  category: string;
  brand: string | null;
  grade: string | null;
  unit: string;
  /** 0-1 match confidence from the deterministic matcher. */
  confidence: number;
  /** Which matcher stage produced it — so "possible match" stays honest. */
  stage: "exact" | "fuzzy" | "category";
};

export type ProductSearchOutcome = {
  /** True only when at least one match cleared the confident threshold. */
  confident: boolean;
  matches: SourcingProductMatch[];
  /** Set instead of confident matches when the assistant must ask (§5, §24). */
  needsClarification: boolean;
  /** Close-but-not-confident options to offer, e.g. 10mm/16mm for a 12mm ask. */
  alternatives: SourcingProductMatch[];
};

/**
 * Whether a supplier's region matches the requested delivery location.
 *
 * This is a DISCLOSURE attribute only — see supplier-search.ts's
 * classifyLocality() and pipeline.ts's runSourcingTurn(). It must never be
 * used to remove an otherwise-eligible supplier from price comparison; a
 * cheaper NON_LOCAL or UNKNOWN supplier must still compete on landed cost.
 *
 *   LOCAL     — SupplierProfile.region textually matches the requested
 *               delivery location (same district/place).
 *   STATE     — the supplier's pricing/region resolves, via the platform's
 *               real PricingDistrict -> PricingState hierarchy, to the SAME
 *               state as the requested delivery location, even though it is
 *               not the same district. e.g. a "Tamilnadu"-region supplier's
 *               price IS applicable when the customer requests "Erode",
 *               because Erode is a Tamil Nadu district. This is a PRICING
 *               APPLICABILITY signal, not a statement about physical
 *               proximity or freight — see calculateLandedCost/dataGaps for
 *               the (separate) freight-known-vs-unknown distinction.
 *   NON_LOCAL — the supplier has a region on file, and it resolves to a
 *               different state (or cannot be matched at all against the
 *               requested location).
 *   UNKNOWN   — the supplier has no region on file at all. Never coerced
 *               into LOCAL, STATE or NON_LOCAL, and never a reason for
 *               exclusion.
 */
export type SourcingLocality = "LOCAL" | "STATE" | "NON_LOCAL" | "UNKNOWN";

/**
 * A candidate supplier for the requirement. Every field here comes from the
 * database / live listings feed — nothing is inferred.
 */
export type SourcingSupplierCandidate = {
  supplierId: string;
  supplierName: string;
  /** SupplierProfile.region — null when the supplier hasn't set one. */
  location: string | null;
  /** Locality relative to the requested delivery location. Disclosure only. */
  locality: SourcingLocality;
  productId: string;
  productName: string;
  /** Availability derived from stock/maxServiceableQty only. */
  availability: "IN_STOCK" | "PARTIAL" | "UNKNOWN";
  /** Units the supplier can actually serve, when known. */
  serviceableQuantity: number | null;
  /** Effective unit price for the requested quantity (tier-resolved). */
  basePrice: number | null;
  unit: string;
  minimumOrderQuantity: number | null;
  /** Null = platform has no verified delivery-capability data. */
  deliveryAvailable: boolean | null;
  estimatedDeliveryDays: number | null;
  /** Mean of SupplierRating delivery+quality, 0-5. Null when never rated. */
  historicalRating: number | null;
  /** historicalRating expressed 0-100. Null when never rated. */
  reliabilityScore: number | null;
  /** Does the listing match the requested brand/spec exactly? */
  specificationMatch: boolean;
  verifiedBadge: boolean;
  /** Optional distance / service-area / freight metadata (additive). */
  distanceKm?: number | null;
  distanceSource?: string | null;
  freightSource?: string | null;
  servesArea?: boolean | null;
  serviceCoverageReason?: string | null;
  freightPerKmPerMtApplied?: number | null;
};

/** Deterministic landed-cost breakdown (§7). Never computed by the LLM. */
export type LandedCostBreakdown = {
  quantity: number;
  unitMaterialPrice: number | null;
  materialCost: number | null;
  freightCost: number | null;
  deliveryCharges: number | null;
  handlingCharges: number | null;
  taxAmount: number | null;
  estimatedLandedCost: number | null;
  unitLandedCost: number | null;
  /** Which inputs were unavailable, e.g. ["freight"]. Drives disclosure. */
  dataGaps: string[];
  /** Named assumptions applied, e.g. ["taxRatePercent=18 (platform default)"]. */
  assumptions: string[];
};

/** A ranked, explainable sourcing option (§8). */
export type RankedSupplierOption = {
  supplierId: string;
  supplierName: string;
  productId: string;
  rank: number;
  /** 0-100 transparent score. */
  recommendationScore: number;
  reasons: string[];
  dataGaps: string[];
  landedCost: LandedCostBreakdown;
  candidate: SourcingSupplierCandidate;
};

/** One turn of the assistant transcript (SourcingSession.conversationJson). */
export type SourcingTurn = {
  role: "user" | "assistant";
  content: string;
  at: string;
};

/** Names of the tools that actually exist. Nothing else is invocable. */
export const SOURCING_TOOLS = [
  "parse_requirement",
  "search_products",
  "find_suppliers",
  "get_current_prices",
  "calculate_landed_cost",
  "rank_suppliers",
  "get_sourcing_status",
  "confirm_recommendation",
] as const;

export type SourcingToolName = (typeof SOURCING_TOOLS)[number];
