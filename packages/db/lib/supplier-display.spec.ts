import { describe, expect, it } from "vitest";
import { createSupplierAnonymizer, HIDE_SUPPLIER_NAMES, resolveSitePincode } from "./supplier-display";

describe("createSupplierAnonymizer", () => {
  it("isolates numbering per request/report instance without cross-instance drift", () => {
    expect(HIDE_SUPPLIER_NAMES).toBe(true);

    const reqA = createSupplierAnonymizer();
    const reqB = createSupplierAnonymizer();

    expect(reqA.getLabel("Acme Steel", "sup-1")).toBe("Supplier 1");
    expect(reqA.getLabel("Bharat Cement", "sup-2")).toBe("Supplier 2");
    expect(reqA.getLabel("Acme Steel", "sup-1")).toBe("Supplier 1");

    // Independent request starts cleanly at Supplier 1
    expect(reqB.getLabel("Bharat Cement", "sup-2")).toBe("Supplier 1");
    expect(reqB.getLabel("Acme Steel", "sup-1")).toBe("Supplier 2");
  });

  it("handles missing identifiers using fallbackIndex", () => {
    const anon = createSupplierAnonymizer();
    expect(anon.getLabel("", "", 2)).toBe("Supplier 3");
    expect(anon.getLabel(null, null)).toBe("Supplier 1");
  });
});

describe("resolveSitePincode", () => {
  it("prefers explicit site.pincode when available", () => {
    expect(resolveSitePincode({ pincode: " 600001 " }, "123 Main Rd, 560001")).toBe("600001");
  });

  it("extracts 6-digit pincode from deliveryAddress when site is absent", () => {
    expect(resolveSitePincode(null, "Plot 12, Guindy, Chennai - 600032")).toBe("600032");
  });

  it("returns null when neither site.pincode nor a 6-digit pincode exists", () => {
    expect(resolveSitePincode({ pincode: "" }, "Site A, Chennai")).toBeNull();
    expect(resolveSitePincode(null, null)).toBeNull();
  });
});

