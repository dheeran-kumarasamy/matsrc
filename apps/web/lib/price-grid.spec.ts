import * as React from "react";
import { describe, it, expect, beforeAll } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import PriceGrid from "../components/products/PriceGrid";

beforeAll(() => {
  (globalThis as any).React = React;
});

describe("PriceGrid", () => {
  it("renders sparse brand × sourceCity matrices without crashing on missing cells", () => {
    const html = renderToStaticMarkup(
      PriceGrid({
        rows: [
          { brand: "Vizag Steel", sourceCity: "Supplier A", price: 54000 },
          { brand: "Jindal Steel", sourceCity: "Supplier B", price: 55500 },
          { brand: "SAIL", sourceCity: "Supplier C", price: undefined },
        ],
      })
    );

    expect(html).toContain("₹54,000");
    expect(html).toContain("₹55,500");
    expect(html).toContain("—");
  });

  it("renders empty state when rows is empty", () => {
    const html = renderToStaticMarkup(PriceGrid({ rows: [] }));
    expect(html).toContain("No source city pricing data available yet");
  });
});
