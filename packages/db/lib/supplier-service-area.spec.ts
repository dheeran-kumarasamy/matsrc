import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  calculateFreightPerKmPerMt,
  convertQuantityToMt,
  estimateRoadDistanceKm,
  evaluateSupplierServiceCoverage,
  parseLegacyRegionTokens,
} from "./supplier-service-area";

describe("supplier-service-area helpers", () => {
  it("estimates realistic Coimbatore <-> Erode road distance using Haversine curvature factor", () => {
    const km = estimateRoadDistanceKm(
      { lat: 11.0168, lng: 76.9558 }, // Coimbatore
      { lat: 11.341, lng: 77.7172 }  // Erode
    );
    assert.ok(km > 90 && km < 130, `expected ~113 km road estimate, got ${km}`);
  });

  it("converts weight units to MT and calculates ₹/km per MT deterministically", () => {
    assert.equal(convertQuantityToMt(2, "MT"), 2);
    assert.equal(convertQuantityToMt(500, "KGS"), 0.5);
    assert.equal(convertQuantityToMt(20, "BAG"), null);

    // 100 km * 2 MT * ₹15/km/MT = ₹3,000
    assert.equal(
      calculateFreightPerKmPerMt({
        ratePerKmPerMt: 15,
        distanceKm: 100,
        quantity: 2,
        unit: "MT",
      }),
      3000
    );

    // 50 km * 500 KG (0.5 MT) * ₹10/km/MT = ₹250
    assert.equal(
      calculateFreightPerKmPerMt({
        ratePerKmPerMt: 10,
        distanceKm: 50,
        quantity: 500,
        unit: "KGS",
      }),
      250
    );

    // Non-weight units return null (never guessed)
    assert.equal(
      calculateFreightPerKmPerMt({
        ratePerKmPerMt: 10,
        distanceKm: 50,
        quantity: 100,
        unit: "BAG",
      }),
      null
    );
  });

  it("enforces STRICT_AREAS vs RADIUS_AROUND_ORIGIN vs legacy fallback", () => {
    const strictSupplier = {
      serviceAreaMode: "STRICT_AREAS" as const,
      serviceRadiusKm: null,
      serviceAreas: [{ districtId: "d-cbe", districtName: "Coimbatore" }],
    };

    assert.equal(
      evaluateSupplierServiceCoverage({
        supplier: strictSupplier,
        targetDistrictId: "d-cbe",
        targetLocation: "Coimbatore",
        distanceKm: 10,
      }).servesArea,
      true
    );

    assert.equal(
      evaluateSupplierServiceCoverage({
        supplier: strictSupplier,
        targetDistrictId: "d-ero",
        targetLocation: "Erode",
        distanceKm: 95,
      }).servesArea,
      false
    );

    const radiusSupplier = {
      serviceAreaMode: "RADIUS_AROUND_ORIGIN" as const,
      serviceRadiusKm: 100,
      serviceAreas: [{ districtId: "d-cbe", districtName: "Coimbatore" }],
    };

    assert.equal(
      evaluateSupplierServiceCoverage({
        supplier: radiusSupplier,
        targetDistrictId: "d-tip",
        targetLocation: "Tiruppur",
        distanceKm: 65,
      }).servesArea,
      true
    );

    assert.equal(
      evaluateSupplierServiceCoverage({
        supplier: radiusSupplier,
        targetDistrictId: "d-chn",
        targetLocation: "Chennai",
        distanceKm: 500,
      }).servesArea,
      false
    );

    // Legacy unmigrated supplier returns true on match, null otherwise (never silently excluded)
    const legacy = {
      serviceAreaMode: null,
      serviceRadiusKm: null,
      serviceAreas: [],
      legacyRegion: "Coimbatore, Tiruppur, Erode",
    };
    assert.deepEqual(parseLegacyRegionTokens(legacy.legacyRegion), ["Coimbatore", "Tiruppur", "Erode"]);
    assert.equal(
      evaluateSupplierServiceCoverage({
        supplier: legacy,
        targetDistrictId: "d-ero",
        targetLocation: "Erode",
        distanceKm: null,
      }).servesArea,
      true
    );
    assert.equal(
      evaluateSupplierServiceCoverage({
        supplier: legacy,
        targetDistrictId: "d-mad",
        targetLocation: "Madurai",
        distanceKm: null,
      }).servesArea,
      null
    );
  });
});

