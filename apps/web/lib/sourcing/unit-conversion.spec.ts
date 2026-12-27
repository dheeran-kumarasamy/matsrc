import { describe, expect, it } from "vitest";
import { convertQuantityToListingUnit } from "./unit-conversion";

describe("convertQuantityToListingUnit", () => {
  it("converts kg to MT accurately (e.g. 100 kg -> 0.1 MT, 500 kg -> 0.5 MT)", () => {
    const r100 = convertQuantityToListingUnit(100, "kg", "MT");
    expect(r100.quantity).toBe(0.1);
    expect(r100.converted).toBe(true);
    expect(r100.incompatible).toBe(false);
    expect(r100.note).toBe("100 kg = 0.1 MT");

    const r500 = convertQuantityToListingUnit(500, "kg", "MT");
    expect(r500.quantity).toBe(0.5);
    expect(r500.converted).toBe(true);
    expect(r500.note).toBe("500 kg = 0.5 MT");
  });

  it("treats tonnes and MT as equivalent without conversion", () => {
    const res = convertQuantityToListingUnit(2, "tonnes", "MT");
    expect(res.quantity).toBe(2);
    expect(res.converted).toBe(false);
    expect(res.note).toBeNull();
  });

  it("converts tonnes to kg when listing is priced per kg", () => {
    const res = convertQuantityToListingUnit(2.5, "tonnes", "kg");
    expect(res.quantity).toBe(2500);
    expect(res.converted).toBe(true);
    expect(res.note).toBe("2.5 tonnes = 2,500 kg");
  });

  it("flags incompatible units without inventing a conversion factor", () => {
    const res = convertQuantityToListingUnit(10, "bags", "MT");
    expect(res.quantity).toBe(10);
    expect(res.converted).toBe(false);
    expect(res.incompatible).toBe(true);
    expect(res.note).toContain("Unit mismatch");
  });
});

