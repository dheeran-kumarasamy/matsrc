import { describe, expect, it } from "vitest";
import { sanitizeOrderTrackingNote } from "./order-tracking-note";

describe("sanitizeOrderTrackingNote", () => {
  it("strips legacy (₹.../unit) suffixes from buyer quotation confirmation notes", () => {
    expect(sanitizeOrderTrackingNote("Buyer confirmed quotation from Pioneer Steel (₹78500/unit)")).toBe(
      "Buyer confirmed quotation from Pioneer Steel"
    );
    expect(sanitizeOrderTrackingNote("Buyer switched quotation to Pioneer Steel (₹1,250.50/unit)")).toBe(
      "Buyer switched quotation to Pioneer Steel"
    );
    expect(sanitizeOrderTrackingNote("Buyer confirmed quotation for Vizag Steel 12mm TMT Bar Fe 550D (₹64570/unit)")).toBe(
      "Buyer confirmed quotation for Vizag Steel 12mm TMT Bar Fe 550D"
    );
  });

  it("leaves unrelated tracking notes untouched", () => {
    expect(sanitizeOrderTrackingNote("Supplier marked order as Dispatched")).toBe(
      "Supplier marked order as Dispatched"
    );
    expect(sanitizeOrderTrackingNote("Aggregation pool locked at ₹4500.00/unit")).toBe(
      "Aggregation pool locked at ₹4500.00/unit"
    );
  });

  it("returns null for empty or nullish notes", () => {
    expect(sanitizeOrderTrackingNote(null)).toBeNull();
    expect(sanitizeOrderTrackingNote(undefined)).toBeNull();
    expect(sanitizeOrderTrackingNote("   ")).toBeNull();
  });
});
