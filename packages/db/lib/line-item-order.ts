// Shared line-item ordering & grouping helper (packages/db/lib/line-item-order.ts).
//
// Business rules:
//   1. Going forward, orders preserve the sequence in which products were added
//      to the cart (`sortOrder`), while updating an existing cart item's
//      quantity never changes its `sortOrder`.
//   2. Similar products are grouped together by `category + product type/family`
//      in a single flat list (no group header rows):
//        - Groups appear in the order their FIRST item was added to the cart.
//        - Items inside each group stay in exact add-to-cart order.
//        Example: [1: Vizag 8mm TMT (Steel), 2: Binding Wire (Steel),
//                  3: JSW 10mm TMT (TMT Bars), 4: ACC PPC Cement (Cement)]
//              -> [Vizag 8mm TMT, JSW 10mm TMT, Binding Wire, ACC PPC Cement]
//   3. Existing / historical orders (where every line item has `sortOrder == null`)
//      are left completely untouched — returned in their original order.

export interface LineItemOrderMeta {
  sortOrder?: number | null;
  productName?: string | null;
  category?: string | null;
}

/**
 * Normalizes a product into a canonical `category::family` group key so
 * listings that represent the same product type sit together even if one
 * supplier filed a TMT bar under "Steel" and another under "TMT Bars".
 */
export function deriveProductGroupKey(input: {
  productName?: string | null;
  category?: string | null;
}): string {
  const name = (input.productName ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  const category = (input.category ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  const combined = `${category} ${name}`.trim();

  if (/\bbinding\s*wire\b|\bms\s*annealed\b/.test(combined)) {
    return "steel::binding_wire";
  }
  if (/\btmt\b|\brebar\b|\bneosteel\b|\bfe\s*-?\s*(?:415|500|550)\b/.test(combined)) {
    return "steel::tmt_bar";
  }
  if (/\bcement\b|\bopc\b|\bppc\b|\bpsc\b/.test(combined)) {
    if (/\bopc\b/.test(combined)) return "cement::opc";
    if (/\bppc\b/.test(combined)) return "cement::ppc";
    if (/\bpsc\b/.test(combined)) return "cement::psc";
    return "cement::cement";
  }
  if (/\baac\b/.test(combined) && /\bblock/.test(combined)) {
    return "blocks::aac_block";
  }
  if (/\b(?:solid|hollow|concrete)\s*block/.test(combined)) {
    return "blocks::concrete_block";
  }
  if (/\bbrick/.test(combined)) {
    return "bricks::brick";
  }
  if (/\bm[\s-]*sand\b|\bmanufactured\s*sand\b/.test(combined)) {
    return "sand::m_sand";
  }
  if (/\bp[\s-]*sand\b|\bplastering\s*sand\b/.test(combined)) {
    return "sand::p_sand";
  }
  if (/\bsand\b/.test(combined)) {
    return "sand::sand";
  }
  if (/\baggregate|\bjelly\b|\bblue\s*metal\b/.test(combined)) {
    return "aggregate::aggregate";
  }
  if (/\brmc\b|\bready[\s-]*mix\s*concrete\b/.test(combined)) {
    return "concrete::rmc";
  }

  const normCat = category || "other";
  // Strip size tokens (e.g. 8mm, 12mm, 20 mm) so size variants of the same product family stay grouped.
  const normName = name
    .replace(/\b\d+(?:\.\d+)?\s*(?:mm|cm|m|inch|in|ft)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  return `${normCat}::${normName || normCat}`;
}

function hasValidSortOrder(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Sorts line items by stable add-to-cart order grouped by `category + product type/family`.
 *
 * SAFETY FOR EXISTING ORDERS: when NO item carries a numeric `sortOrder` (all
 * `null`/`undefined`), returns a shallow copy in the exact original order so
 * historical orders/POs/invoices are never reordered.
 */
export function sortLineItemsByCartOrder<T>(
  items: readonly T[],
  getMeta: (item: T) => LineItemOrderMeta
): T[] {
  if (items.length <= 1) return [...items];

  const decorated = items.map((item, originalIndex) => {
    const meta = getMeta(item);
    return {
      item,
      originalIndex,
      sortOrder: hasValidSortOrder(meta.sortOrder) ? meta.sortOrder : null,
      groupKey: deriveProductGroupKey({
        productName: meta.productName,
        category: meta.category,
      }),
    };
  });

  // Never disturb legacy/existing orders whose rows have no recorded sortOrder.
  if (decorated.every((entry) => entry.sortOrder === null)) {
    return [...items];
  }

  // Record each group's first-added position (minimum sortOrder in the group;
  // items missing sortOrder are placed after ordered items).
  const groupFirstOrder = new Map<string, { hasOrder: boolean; sortOrder: number; firstIdx: number }>();
  for (const entry of decorated) {
    const prev = groupFirstOrder.get(entry.groupKey);
    const hasOrder = entry.sortOrder !== null;
    const rankOrder = entry.sortOrder ?? Number.MAX_SAFE_INTEGER;
    if (!prev) {
      groupFirstOrder.set(entry.groupKey, { hasOrder, sortOrder: rankOrder, firstIdx: entry.originalIndex });
      continue;
    }
    if (
      (hasOrder && !prev.hasOrder) ||
      (hasOrder === prev.hasOrder &&
        (rankOrder < prev.sortOrder ||
          (rankOrder === prev.sortOrder && entry.originalIndex < prev.firstIdx)))
    ) {
      groupFirstOrder.set(entry.groupKey, { hasOrder, sortOrder: rankOrder, firstIdx: entry.originalIndex });
    }
  }

  decorated.sort((a, b) => {
    const gA = groupFirstOrder.get(a.groupKey)!;
    const gB = groupFirstOrder.get(b.groupKey)!;

    if (gA.hasOrder !== gB.hasOrder) return gA.hasOrder ? -1 : 1;
    if (gA.sortOrder !== gB.sortOrder) return gA.sortOrder - gB.sortOrder;
    if (gA.firstIdx !== gB.firstIdx) return gA.firstIdx - gB.firstIdx;

    const aHas = a.sortOrder !== null;
    const bHas = b.sortOrder !== null;
    if (aHas !== bHas) return aHas ? -1 : 1;
    if (aHas && bHas && a.sortOrder! !== b.sortOrder!) return a.sortOrder! - b.sortOrder!;

    return a.originalIndex - b.originalIndex;
  });

  return decorated.map((entry) => entry.item);
}

/**
 * Sorts items using `sortLineItemsByCartOrder` and assigns sequential
 * 0-based `sortOrder` values for persistence on newly created orders.
 */
export function assignGroupedSortOrder<T>(
  items: readonly T[],
  getMeta: (item: T) => LineItemOrderMeta
): Array<{ item: T; sortOrder: number }> {
  const withFallback = items.map((item, idx) => {
    const meta = getMeta(item);
    return {
      item,
      sortOrder: hasValidSortOrder(meta.sortOrder) ? meta.sortOrder : idx,
      productName: meta.productName,
      category: meta.category,
    };
  });
  const sorted = sortLineItemsByCartOrder(withFallback, (entry) => entry);
  return sorted.map((entry, index) => ({ item: entry.item, sortOrder: index }));
}

