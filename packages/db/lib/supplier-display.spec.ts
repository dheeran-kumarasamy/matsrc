import { describe, expect, it } from "vitest";
import { createSupplierAnonymizer, HIDE_SUPPLIER_NAMES } from "./supplier-display";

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

