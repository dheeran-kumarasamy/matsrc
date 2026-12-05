import { describe, expect, it } from "vitest";
import {
  isSupplierNavActive,
  SUPPLIER_NAV_LINKS,
  SupplierNav,
  SupplierNavMobileTrigger,
} from "@/components/supplier/SupplierNav";
import { SupplierHeader } from "@/components/supplier/SupplierHeader";

describe("Supplier mobile & desktop navigation", () => {
  it("exports SupplierNav, SupplierNavMobileTrigger, and SupplierHeader", () => {
    expect(typeof SupplierNav).toBe("function");
    expect(typeof SupplierNavMobileTrigger).toBe("function");
    expect(typeof SupplierHeader).toBe("function");
  });

  it("includes all supplier portal destinations in SUPPLIER_NAV_LINKS", () => {
    const hrefs = SUPPLIER_NAV_LINKS.map((l) => l.href);
    expect(hrefs).toEqual([
      "/dashboard",
      "/listings",
      "/orders",
      "/rfqs",
      "/reports/market-intelligence",
      "/purchase-orders",
      "/onboarding",
      "/profile",
    ]);
  });

  it("matches exact and nested routes cleanly with isSupplierNavActive", () => {
    expect(isSupplierNavActive("/orders", "/orders")).toBe(true);
    expect(isSupplierNavActive("/orders/ord-123", "/orders")).toBe(true);
    expect(isSupplierNavActive("/orders-archive", "/orders")).toBe(false);
    expect(isSupplierNavActive("/dashboard", "/listings")).toBe(false);
  });
});
