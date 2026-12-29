import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  assignGroupedSortOrder,
  deriveProductGroupKey,
  sortLineItemsByCartOrder,
} from "./line-item-order";

describe("line-item-order", () => {
  it("groups TMT bars across Steel and TMT Bars categories while keeping Binding Wire separate", () => {
    assert.equal(
      deriveProductGroupKey({ category: "Steel", productName: "Vizag Steel 8mm TMT Bar Fe 500/550D" }),
      "steel::tmt_bar"
    );
    assert.equal(
      deriveProductGroupKey({ category: "TMT Bars", productName: "JSW Neosteel 500/550D 10mm TMT Bar" }),
      "steel::tmt_bar"
    );
    assert.equal(
      deriveProductGroupKey({ category: "Steel", productName: "Bestarc Binding Wire" }),
      "steel::binding_wire"
    );
    assert.equal(
      deriveProductGroupKey({ category: "Cement", productName: "ACC Cement PPC Cement" }),
      "cement::ppc"
    );
  });

  it("leaves existing orders (all sortOrder null) completely untouched", () => {
    const legacy = [
      { id: "a", sortOrder: null, category: "Cement", productName: "ACC Cement PPC Cement" },
      { id: "b", sortOrder: null, category: "Steel", productName: "Vizag Steel 8mm TMT Bar" },
      { id: "c", sortOrder: null, category: "Steel", productName: "Bestarc Binding Wire" },
      { id: "d", sortOrder: null, category: "TMT Bars", productName: "JSW Neosteel 10mm TMT Bar" },
    ];
    const sorted = sortLineItemsByCartOrder(legacy, (i) => i);
    assert.deepEqual(
      sorted.map((i) => i.id),
      ["a", "b", "c", "d"]
    );
  });

  it("groups stably by category+product family using first-added group position and add order inside groups", () => {
    const cart = [
      { id: "1", sortOrder: 0, category: "Steel", productName: "Vizag Steel 8mm TMT Bar Fe 500/550D" },
      { id: "2", sortOrder: 1, category: "Steel", productName: "Bestarc Binding Wire" },
      { id: "3", sortOrder: 2, category: "TMT Bars", productName: "JSW Neosteel 500/550D 10mm TMT Bar" },
      { id: "4", sortOrder: 3, category: "Cement", productName: "UltraTech Cement PPC Cement" },
      { id: "5", sortOrder: 4, category: "Steel", productName: "Binding Wire" },
    ];
    const sorted = sortLineItemsByCartOrder(cart, (i) => i);
    assert.deepEqual(
      sorted.map((i) => i.id),
      ["1", "3", "2", "5", "4"]
    );
  });

  it("preserves exact relative order inside a group even if a later-added item is smaller diameter", () => {
    const cart = [
      { id: "20mm", sortOrder: 0, category: "Steel", productName: "Vizag Steel 20mm TMT Bar" },
      { id: "cement", sortOrder: 1, category: "Cement", productName: "Dalmia PPC Cement" },
      { id: "8mm", sortOrder: 2, category: "Steel", productName: "Vizag Steel 8mm TMT Bar" },
    ];
    const assigned = assignGroupedSortOrder(cart, (i) => i);
    assert.deepEqual(
      assigned.map((a) => ({ id: a.item.id, sortOrder: a.sortOrder })),
      [
        { id: "20mm", sortOrder: 0 },
        { id: "8mm", sortOrder: 1 },
        { id: "cement", sortOrder: 2 },
      ]
    );
  });
});

