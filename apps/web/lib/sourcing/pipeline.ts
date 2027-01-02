// The sourcing turn pipeline — the fixed tool sequence for one customer message.
//
// FLOW (§15's Understand -> Search -> Compare -> Recommend):
//   parse_requirement
//     -> (incomplete?) ask ONE clarification question and stop
//   search_products
//     -> (no confident match?) present real alternatives and stop
//   find_suppliers
//     -> (none?) say so plainly and stop
//   get_current_prices + calculate_landed_cost   [deterministic]
//   rank_suppliers                                [deterministic]
//   explain                                       [AI, optional]
//
// The sequence is code, not a model decision — the LLM cannot skip a step,
// invent a step, or call a tool out of order (§20 unauthorized tool invocation).

import {
  calculateFreightPerKmPerMt,
  evaluateSupplierServiceCoverage,
  type FreightSource,
  type GeoPoint,
} from "@matsrc/db";
import { explainRecommendation, parseRequirement } from "./agent";
import { buildDecision } from "./decision-engine";
import { resolveRouteDistance, type ResolvedDistance } from "./distance";
import { calculateLandedCost } from "./landed-cost";
import { resolveFreight } from "./price-lookup";
import { computePriceHistory } from "./price-history";
import { searchProducts } from "./product-search";
import { canRecommend, rankSuppliers, recommendationHeadline } from "./ranking";
import { isRequirementComplete, nextClarificationQuestion } from "./requirement-extractor";
import {
  loadFreightObservations,
  loadGeographyIndex,
  loadMasterData,
  loadSourcingListings,
  loadSupplierLeadTimes,
  resolveDeliveryTarget,
} from "./sourcing-data";
import {
  loadPriceHistoryRows,
  resolveCanonicalSkuId,
  resolveDistrictId,
} from "./sourcing-intelligence-data";
import { findSuppliers, type SupplierListingRow } from "./supplier-search";
import { convertQuantityToListingUnit } from "./unit-conversion";
import type {
  ProductSearchOutcome,
  RankedSupplierOption,
  SourcingRequirement,
  SourcingRequirementItem,
  SourcingSupplierCandidate,
} from "./types";
import type { SourcingDecision } from "./decision-engine";

/** Per-item sourcing result, enabling multi-product queries like "8mm 100kg and 10mm 500kg". */
export type SourcingItemTurnResult = {
  itemKey: string;
  label: string;
  material: string | null;
  specification: string | null;
  brand: string | null;
  requestedQuantity: number | null;
  requestedUnit: string | null;
  effectiveQuantity: number | null;
  effectiveUnit: string | null;
  convertedNote: string | null;
  stage: "COLLECTING" | "NO_PRODUCT" | "NO_SUPPLIER" | "RECOMMENDED";
  productSearch: ProductSearchOutcome | null;
  suppliers: SourcingSupplierCandidate[];
  options: RankedSupplierOption[];
  headline: string | null;
};

/** What the UI needs to render one assistant turn. */
export type SourcingTurnResult = {
  /** Which stage the session reached — drives the UI progress rail. */
  stage: "COLLECTING" | "NO_PRODUCT" | "NO_SUPPLIER" | "RECOMMENDED";
  requirement: SourcingRequirement;
  /** The assistant's message for this turn. */
  message: string;
  /** Present only while information necessary for sourcing is missing. */
  question: string | null;
  productSearch: ProductSearchOutcome | null;
  suppliers: SourcingSupplierCandidate[];
  options: RankedSupplierOption[];
  headline: string | null;
  /** True when a consequential action is available and needs approval (§14). */
  awaitingApproval: boolean;
  /** Phase 8 — full sourcing intelligence decision. Null for non-RECOMMENDED stages. */
  decision: SourcingDecision | null;
  /** Per-item results covering 1 or more products requested in this session. */
  itemResults: SourcingItemTurnResult[];
  diagnostics: {
    requirementSource: "ai" | "deterministic";
    aiFailed: boolean;
    explanationSource: "ai" | "template" | null;
    latencyMs: number;
  };
};

export type RunTurnInput = {
  message: string;
  existing: SourcingRequirement;
  now?: Date;
  /** True when the customer's delivery deadline is within 7 days. */
  urgentDelivery?: boolean;
  /** Optional pinned coordinates from the selected Site row. */
  siteCoords?: GeoPoint | null;
};

function readPlatformFallbackFreightRate(): number | null {
  const raw = process.env.DEFAULT_FREIGHT_RATE_PER_KM_PER_MT?.trim();
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function formatItemLabel(item: SourcingRequirementItem): string {
  return [item.specification, item.material].filter(Boolean).join(" ") || "Requested item";
}

function inr(amount: number): string {
  return `₹${Math.round(amount).toLocaleString("en-IN")}`;
}

function itemsFromRequirement(requirement: SourcingRequirement): SourcingRequirementItem[] {
  if (requirement.items && requirement.items.length > 0) {
    return requirement.items.map((item, idx) => ({ ...item, id: item.id || `item-${idx}` }));
  }
  if (requirement.material || requirement.specification || requirement.quantity !== null) {
    return [
      {
        id: "item-0",
        material: requirement.material,
        specification: requirement.specification,
        quantity: requirement.quantity,
        unit: requirement.unit,
        brand: requirement.brand,
      },
    ];
  }
  return [];
}

/**
 * Runs one full sourcing turn (single-item OR multi-item). Every figure in the
 * result is computed by the deterministic modules; only `message` may have been
 * phrased by the LLM.
 */
export async function runSourcingTurn(input: RunTurnInput): Promise<SourcingTurnResult> {
  const started = Date.now();
  const masterData = await loadMasterData();

  // ── 1. parse_requirement ──
  const extraction = await parseRequirement({
    message: input.message,
    existing: input.existing,
    knownBrands: masterData.brands,
    knownLocations: masterData.locations,
    now: input.now,
  });

  const requirement = extraction.requirement;
  const baseDiagnostics = {
    requirementSource: extraction.source,
    aiFailed: extraction.aiFailed,
    explanationSource: null as "ai" | "template" | null,
  };

  const items = itemsFromRequirement(requirement);

  // ── 2. Ask ONLY if something sourcing-critical is missing ──
  // Still preview product matches when material/spec are already known so the
  // buyer gets instant feedback while selecting their site/location.
  if (!isRequirementComplete(requirement) || items.length === 0) {
    const question = nextClarificationQuestion(requirement);
    let previewItemResults: SourcingItemTurnResult[] = [];
    let previewMessage = question ?? "Could you tell me a little more about what you need?";

    if (items.length > 0 && items.some((i) => i.material || i.specification)) {
      try {
        const { matchable } = await loadSourcingListings();
        const previewLines: string[] = [];
        previewItemResults = items.map((item) => {
          const itemReq: SourcingRequirement = {
            ...requirement,
            material: item.material,
            specification: item.specification,
            quantity: item.quantity,
            unit: item.unit,
            brand: item.brand,
          };
          const ps = searchProducts({ requirement: itemReq, listings: matchable });
          const brands = Array.from(
            new Set(ps.matches.map((m) => m.brand).filter((b): b is string => Boolean(b)))
          );
          const label = formatItemLabel(item);
          const qtyText =
            item.quantity !== null && item.unit
              ? `${item.quantity.toLocaleString("en-IN", { maximumFractionDigits: 3 })} ${item.unit}`
              : null;
          if (ps.confident) {
            previewLines.push(
              `• ${label}${qtyText ? ` (${qtyText})` : ""} — ${ps.matches.length} listing${ps.matches.length === 1 ? "" : "s"}${brands.length > 0 ? ` across ${brands.join(", ")}` : ""}`
            );
          } else {
            previewLines.push(`• ${label}${qtyText ? ` (${qtyText})` : ""} — no exact match yet`);
          }
          return {
            itemKey: item.id,
            label,
            material: item.material,
            specification: item.specification,
            brand: item.brand,
            requestedQuantity: item.quantity,
            requestedUnit: item.unit,
            effectiveQuantity: item.quantity,
            effectiveUnit: ps.matches[0]?.unit ?? item.unit,
            convertedNote: null,
            stage: "COLLECTING" as const,
            productSearch: ps,
            suppliers: [],
            options: [],
            headline: null,
          };
        });
        if (previewLines.length > 0 && question) {
          previewMessage = `Got it! Here's what I understood:\n${previewLines.join("\n")}\n\n${question}`;
        }
      } catch {
        // Non-fatal: still ask the clarification question cleanly.
      }
    }

    const firstPreviewSearch = previewItemResults[0]?.productSearch ?? null;
    const updatedRequirement: SourcingRequirement =
      items.length > 0 ? { ...requirement, items } : requirement;

    return {
      stage: "COLLECTING",
      requirement: updatedRequirement,
      message: previewMessage,
      question,
      productSearch: firstPreviewSearch,
      suppliers: [],
      options: [],
      headline: null,
      awaitingApproval: false,
      decision: null,
      itemResults: previewItemResults,
      diagnostics: { ...baseDiagnostics, latencyMs: Date.now() - started },
    };
  }

  // Also check if any secondary item is missing its quantity/unit.
  const itemMissingQty = items.find((item) => item.quantity === null || !item.unit);
  if (itemMissingQty) {
    const label = formatItemLabel(itemMissingQty);
    const question = `What quantity and unit do you need for ${label}?`;
    return {
      stage: "COLLECTING",
      requirement: { ...requirement, items },
      message: question,
      question,
      productSearch: null,
      suppliers: [],
      options: [],
      headline: null,
      awaitingApproval: false,
      decision: null,
      itemResults: [],
      diagnostics: { ...baseDiagnostics, latencyMs: Date.now() - started },
    };
  }

  // ── 3. Load active listings, lead times, geography and delivery target ONCE ──
  const [{ matchable, rows }, leadTimes, geography, deliveryTarget] = await Promise.all([
    loadSourcingListings(),
    loadSupplierLeadTimes(),
    // Real district -> state hierarchy, used ONLY to recognise that a
    // supplier's state-level region (e.g. "Tamilnadu") is a pricing match
    // for a district-level request (e.g. "Erode") — never to exclude a
    // candidate. Failing soft here (falling back to no STATE tier) must
    // never break a sourcing turn.
    loadGeographyIndex().catch((err) => {
      console.warn("[sourcing] geography index unavailable:", err instanceof Error ? err.message : err);
      return undefined;
    }),
    resolveDeliveryTarget(requirement.location, input.siteCoords ?? null),
  ]);

  const rowsWithLeadTimes = rows.map((row) => ({
    ...row,
    leadTimeDays: leadTimes.get(row.supplierId) ?? null,
  }));

  const supplierMetaById = new Map<string, SupplierListingRow>();
  for (const row of rowsWithLeadTimes) {
    if (!supplierMetaById.has(row.supplierId)) {
      supplierMetaById.set(row.supplierId, row);
    }
  }

  // ── 4. Run product search + supplier matching for EVERY requested item ──
  const itemSearchData = items.map((item) => {
    const itemReq: SourcingRequirement = {
      ...requirement,
      material: item.material,
      specification: item.specification,
      quantity: item.quantity,
      unit: item.unit,
      brand: item.brand,
    };
    const productSearch = searchProducts({ requirement: itemReq, listings: matchable });
    const listingUnit = productSearch.matches[0]?.unit ?? item.unit;
    const conversion = convertQuantityToListingUnit(item.quantity, item.unit, listingUnit);

    const candidates = productSearch.confident
      ? findSuppliers({
          requirement: { ...itemReq, quantity: conversion.quantity },
          productMatches: productSearch.matches,
          listings: rowsWithLeadTimes,
          geography,
          // Always expose all brands for a given size/dimension so the buyer
          // can choose across every brand (even if one supplier stocks multiple).
          preserveBrands: true,
        })
      : [];

    return { item, itemReq, productSearch, conversion, listingUnit, candidates };
  });

  // Load freight observations + per-supplier route distances ONCE across all items.
  const allProductIds = Array.from(
    new Set(itemSearchData.flatMap((entry) => entry.candidates.map((c) => c.productId)))
  );
  const allSupplierIds = Array.from(
    new Set(itemSearchData.flatMap((entry) => entry.candidates.map((c) => c.supplierId)))
  );
  const [freightByProduct, distanceEntries] = await Promise.all([
    loadFreightObservations(allProductIds),
    Promise.all(
      allSupplierIds.map(async (supplierId): Promise<[string, ResolvedDistance]> => {
        const meta = supplierMetaById.get(supplierId);
        const dist = await resolveRouteDistance({
          originPoint: meta?.dispatchPoint ?? null,
          originDistrictCode: meta?.dispatchDistrictCode ?? null,
          destPoint: deliveryTarget.point,
          destDistrictCode: deliveryTarget.districtCode,
        });
        return [supplierId, dist];
      })
    ),
  ]);
  const distanceBySupplier = new Map<string, ResolvedDistance>(distanceEntries);
  const platformFallbackRate = readPlatformFallbackFreightRate();
  let excludedForServiceArea = 0;

  // ── 5. Service-area filter, freight/landed cost & deterministic ranking per item ──
  const itemResults: SourcingItemTurnResult[] = itemSearchData.map(
    ({ item, productSearch, conversion, listingUnit, candidates }) => {
      const label = formatItemLabel(item);
      if (!productSearch.confident) {
        return {
          itemKey: item.id,
          label,
          material: item.material,
          specification: item.specification,
          brand: item.brand,
          requestedQuantity: item.quantity,
          requestedUnit: item.unit,
          effectiveQuantity: conversion.quantity || item.quantity,
          effectiveUnit: listingUnit,
          convertedNote: conversion.note,
          stage: "NO_PRODUCT" as const,
          productSearch,
          suppliers: [],
          options: [],
          headline: null,
        };
      }

      if (candidates.length === 0) {
        return {
          itemKey: item.id,
          label,
          material: item.material,
          specification: item.specification,
          brand: item.brand,
          requestedQuantity: item.quantity,
          requestedUnit: item.unit,
          effectiveQuantity: conversion.quantity,
          effectiveUnit: listingUnit,
          convertedNote: conversion.note,
          stage: "NO_SUPPLIER" as const,
          productSearch,
          suppliers: [],
          options: [],
          headline: null,
        };
      }

      const ranking: Array<{
        candidate: SourcingSupplierCandidate;
        landedCost: ReturnType<typeof calculateLandedCost>;
      }> = [];
      const eligibleCandidates: SourcingSupplierCandidate[] = [];

      for (const candidate of candidates) {
        const meta = supplierMetaById.get(candidate.supplierId);
        const dist = distanceBySupplier.get(candidate.supplierId) ?? {
          distanceKm: null,
          durationMinutes: null,
          source: "UNKNOWN" as const,
        };

        const coverage = evaluateSupplierServiceCoverage({
          supplier: {
            serviceAreaMode: meta?.serviceAreaMode ?? null,
            serviceRadiusKm: meta?.serviceRadiusKm ?? null,
            servesAllDistricts: meta?.servesAllDistricts ?? false,
            dispatchDistrictId: meta?.dispatchDistrictId ?? null,
            dispatchDistrictName: meta?.dispatchDistrictName ?? null,
            serviceAreas: meta?.serviceAreas ?? [],
            legacyRegion: meta?.supplierRegion ?? candidate.location,
          },
          targetDistrictId: deliveryTarget.districtId,
          targetLocation: deliveryTarget.districtName ?? requirement.location,
          distanceKm: dist.distanceKm,
        });

        // Respect confirmed strict/radius exclusions. Legacy suppliers with
        // servesArea === null are kept with disclosure until they confirm.
        if (coverage.servesArea === false) {
          excludedForServiceArea += 1;
          continue;
        }

        const itemConv = convertQuantityToListingUnit(item.quantity, item.unit, candidate.unit);
        const observations = freightByProduct.get(candidate.productId) ?? [];

        let freight: number | null = null;
        let freightSource: FreightSource = "UNKNOWN";
        let freightPerKmPerMtApplied: number | null = null;

        const districtRate = coverage.matchedArea?.freightPerKmPerMt ?? null;
        if (districtRate !== null && districtRate > 0) {
          const computed = calculateFreightPerKmPerMt({
            ratePerKmPerMt: districtRate,
            distanceKm: dist.distanceKm,
            quantity: itemConv.quantity,
            unit: candidate.unit,
          });
          if (computed !== null) {
            freight = computed;
            freightSource = "SUPPLIER_DISTRICT_RATE";
            freightPerKmPerMtApplied = districtRate;
          }
        }

        if (freight === null && meta?.defaultFreightPerKmPerMt != null && meta.defaultFreightPerKmPerMt > 0) {
          const computed = calculateFreightPerKmPerMt({
            ratePerKmPerMt: meta.defaultFreightPerKmPerMt,
            distanceKm: dist.distanceKm,
            quantity: itemConv.quantity,
            unit: candidate.unit,
          });
          if (computed !== null) {
            freight = computed;
            freightSource = "SUPPLIER_DEFAULT_RATE";
            freightPerKmPerMtApplied = meta.defaultFreightPerKmPerMt;
          }
        }

        if (freight === null) {
          const obsFreight = resolveFreight(observations, requirement.location).freight;
          if (obsFreight !== null) {
            freight = obsFreight;
            freightSource = "PRICE_POINT_OBSERVATION";
          }
        }

        if (freight === null && platformFallbackRate !== null) {
          const computed = calculateFreightPerKmPerMt({
            ratePerKmPerMt: platformFallbackRate,
            distanceKm: dist.distanceKm,
            quantity: itemConv.quantity,
            unit: candidate.unit,
          });
          if (computed !== null) {
            freight = computed;
            freightSource = "PLATFORM_FALLBACK_RATE";
            freightPerKmPerMtApplied = platformFallbackRate;
          }
        }

        const enrichedCandidate: SourcingSupplierCandidate = {
          ...candidate,
          estimatedDeliveryDays:
            coverage.matchedArea?.estimatedDeliveryDays ?? candidate.estimatedDeliveryDays,
          distanceKm: dist.distanceKm,
          distanceSource: dist.source,
          freightSource,
          servesArea: coverage.servesArea,
          serviceCoverageReason: coverage.reason,
          freightPerKmPerMtApplied,
        };

        eligibleCandidates.push(enrichedCandidate);
        ranking.push({
          candidate: enrichedCandidate,
          landedCost: calculateLandedCost({
            quantity: itemConv.quantity,
            unitMaterialPrice: enrichedCandidate.basePrice,
            freightCost: freight,
            deliveryCharges: null,
            handlingCharges: null,
          }),
        });
      }

      if (eligibleCandidates.length === 0) {
        return {
          itemKey: item.id,
          label,
          material: item.material,
          specification: item.specification,
          brand: item.brand,
          requestedQuantity: item.quantity,
          requestedUnit: item.unit,
          effectiveQuantity: conversion.quantity,
          effectiveUnit: listingUnit,
          convertedNote: conversion.note,
          stage: "NO_SUPPLIER" as const,
          productSearch,
          suppliers: [],
          options: [],
          headline: null,
        };
      }

      const options = rankSuppliers(ranking);
      const headline = recommendationHeadline(options);

      return {
        itemKey: item.id,
        label,
        material: item.material,
        specification: item.specification,
        brand: item.brand,
        requestedQuantity: item.quantity,
        requestedUnit: item.unit,
        effectiveQuantity: conversion.quantity,
        effectiveUnit: listingUnit,
        convertedNote: conversion.note,
        stage: "RECOMMENDED" as const,
        productSearch,
        suppliers: eligibleCandidates,
        options,
        headline,
      };
    }
  );

  // Attach matchedProductIds back onto requirement.items so DB recommendations
  // can be reliably grouped back to their originating item on session read.
  const updatedItems: SourcingRequirementItem[] = items.map((item, idx) => ({
    ...item,
    matchedProductIds: itemResults[idx]?.productSearch?.matches.map((m) => m.productId) ?? [],
  }));
  const updatedRequirement: SourcingRequirement = { ...requirement, items: updatedItems };

  const primary = itemResults[0];
  const anyRecommended = itemResults.some((r) => r.stage === "RECOMMENDED");
  const allNoProduct = itemResults.every((r) => r.stage === "NO_PRODUCT");
  const overallStage = anyRecommended
    ? "RECOMMENDED"
    : allNoProduct
      ? "NO_PRODUCT"
      : "NO_SUPPLIER";

  if (overallStage === "NO_PRODUCT") {
    return {
      stage: "NO_PRODUCT",
      requirement: updatedRequirement,
      message: buildNoProductMessage(updatedRequirement, primary.productSearch ?? { confident: false, matches: [], needsClarification: true, alternatives: [] }),
      question: null,
      productSearch: primary.productSearch,
      suppliers: [],
      options: [],
      headline: null,
      awaitingApproval: false,
      decision: null,
      itemResults,
      diagnostics: { ...baseDiagnostics, latencyMs: Date.now() - started },
    };
  }

  if (overallStage === "NO_SUPPLIER") {
    const locationSuffix = updatedRequirement.location ? ` in ${updatedRequirement.location}` : "";
    const message =
      excludedForServiceArea > 0
        ? `I found suppliers carrying this material, but none currently serve${locationSuffix}. Try another delivery district or ask us to request custom quotations.`
        : `I couldn't find a supplier currently matching this requirement${locationSuffix}. I can request fresh quotations from suppliers who carry this material instead.`;
    return {
      stage: "NO_SUPPLIER",
      requirement: updatedRequirement,
      message,
      question: null,
      productSearch: primary.productSearch,
      suppliers: [],
      options: [],
      headline: null,
      awaitingApproval: false,
      decision: null,
      itemResults,
      diagnostics: { ...baseDiagnostics, latencyMs: Date.now() - started },
    };
  }

  // ── 6. Phase 8: Price intelligence for the primary item ────────────────
  let priceHistory = null;
  try {
    const firstMatchedItem = itemResults.find((r) => r.productSearch?.matches[0]);
    const canonicalProductId = firstMatchedItem?.productSearch?.matches[0]?.canonicalProductId ?? null;
    if (canonicalProductId) {
      const skuId = await resolveCanonicalSkuId(canonicalProductId);
      const districtId = updatedRequirement.location
        ? await resolveDistrictId(updatedRequirement.location)
        : null;
      if (skuId) {
        const rows30 = await loadPriceHistoryRows(skuId, districtId, 30);
        priceHistory = computePriceHistory(rows30, 30);
      }
    }
  } catch (err) {
    console.warn("[sourcing] price intelligence failed:", err instanceof Error ? err.message : err);
  }

  const allOptions = itemResults.flatMap((r) => r.options);
  const allCandidates = itemResults.flatMap((r) => r.suppliers);
  const primaryOptions = primary.options.length > 0 ? primary.options : allOptions;
  const primaryHeadline = primary.headline ?? recommendationHeadline(primaryOptions);

  const decision = buildDecision({
    requirement: updatedRequirement,
    rankedOptions: primaryOptions,
    priceHistory,
    urgentDelivery: input.urgentDelivery ?? false,
  });

  // ── 7. Explanation ──
  let messageText: string;
  let explanationSource: "ai" | "template" = "template";

  if (itemResults.length > 1) {
    const lines = itemResults.map((res) => {
      const qtyText =
        res.requestedQuantity !== null && res.requestedUnit
          ? `${res.requestedQuantity.toLocaleString("en-IN", { maximumFractionDigits: 3 })} ${res.requestedUnit}`
          : "";
      const convSuffix = res.convertedNote ? ` (${res.convertedNote})` : "";
      if (res.stage !== "RECOMMENDED" || res.options.length === 0) {
        return `• ${res.label} ${qtyText}: no active supplier offers found yet.`;
      }
      const brands = Array.from(
        new Set(res.productSearch?.matches.map((m) => m.brand).filter((b): b is string => Boolean(b)) ?? [])
      );
      const top = res.options[0];
      const priceText =
        top.landedCost.estimatedLandedCost !== null
          ? `from ${inr(top.landedCost.estimatedLandedCost)}${top.dataGaps.includes("freight") ? " (excl. freight)" : ""}`
          : "pricing unavailable";
      return `• ${res.label} ${qtyText}${convSuffix}: ${res.options.length} option${res.options.length === 1 ? "" : "s"}${brands.length > 0 ? ` across ${brands.join(", ")}` : ""} — lowest ${priceText}`;
    });
    messageText = `I found options for your ${itemResults.length} items${
      updatedRequirement.location ? ` in ${updatedRequirement.location}` : ""
    }:\n${lines.join("\n")}\n\nPlease confirm your site and pick your preferred brand/supplier for each item below.`;
  } else {
    const res = itemResults[0];
    const brands = Array.from(
      new Set(res.productSearch?.matches.map((m) => m.brand).filter((b): b is string => Boolean(b)) ?? [])
    );
    const explanation = await explainRecommendation(
      primaryHeadline ?? "Available options based on current data",
      updatedRequirement,
      primaryOptions
    );
    explanationSource = explanation.source;
    const convPrefix = res.convertedNote ? `(${res.convertedNote}) ` : "";
    const brandNote =
      brands.length > 1
        ? ` Showing all ${res.options.length} options across ${brands.join(", ")} — select your preferred option below.`
        : "";
    messageText = `${convPrefix}${explanation.text}${brandNote}`;
  }

  console.log(
    `[sourcing] intelligence sessionId=? items=${itemResults.length} trend=${decision.trend.direction} confidence=${decision.confidence.level} timing=${decision.timing.recommendation} risks=${decision.risks.length}`
  );

  return {
    stage: "RECOMMENDED",
    requirement: updatedRequirement,
    message: messageText,
    question: null,
    productSearch: primary.productSearch,
    suppliers: allCandidates,
    options: allOptions,
    headline: primaryHeadline,
    awaitingApproval: itemResults.some((r) => canRecommend(r.options)),
    decision,
    itemResults,
    diagnostics: {
      ...baseDiagnostics,
      explanationSource,
      latencyMs: Date.now() - started,
    },
  };
}

/** §24's "no product found" wording, grounded in the real alternatives found. */
function buildNoProductMessage(
  requirement: SourcingRequirement,
  outcome: ProductSearchOutcome
): string {
  const asked = [requirement.specification, requirement.material].filter(Boolean).join(" ");

  if (outcome.alternatives.length === 0) {
    return `I couldn't find a match for ${
      asked || "that material"
    } in the current catalogue. Could you describe the product differently, or tell me the exact specification you need?`;
  }

  const names = Array.from(new Set(outcome.alternatives.map((match) => match.name))).slice(0, 4);
  return `I couldn't find an exact match for ${
    asked || "that material"
  } in the current catalogue. I found ${names.join(
    ", "
  )}. Would you like to source one of those, or specify another product?`;
}
