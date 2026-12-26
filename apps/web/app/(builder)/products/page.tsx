import type { Metadata } from "next";
import { redirect } from "next/navigation";
import ProductCard from "@/components/products/ProductCard";
import ProductFilters from "@/components/products/ProductFilters";
import Breadcrumbs from "@/components/products/Breadcrumbs";
import { catalogueBreadcrumbs, categoryBreadcrumbs } from "@/lib/breadcrumbs";
import { buildBreadcrumbJsonLd } from "@/lib/json-ld";
import { getSiteUrl } from "@/lib/site-url";
import { getSupplierListings, dedupeByCanonicalGroup, parseListingPrice } from "@/lib/listings";
import { getProductImage } from "@/lib/category-images";
import { prisma } from "@/lib/builder-db";

export const dynamic = "force-dynamic";

interface SearchParams {
  category?: string | string[];
  brand?: string | string[];
  minPrice?: string;
  maxPrice?: string;
  sort?: string;
  q?: string;
}

// P2-D — unique metadata per category-filtered view. Canonical URL policy:
// category-filtered catalogue pages ARE treated as distinct indexable
// discovery pages (they show genuinely different, real content — a filtered
// product set), so each gets its own canonical `?category=` URL rather than
// all collapsing to the bare /products canonical. Other filter params
// (brand/price/sort/q) are NOT given distinct canonicals — they narrow an
// already-indexable page rather than representing a separate discovery
// surface, so their canonical points back to the (optionally
// category-scoped) page without those params, avoiding duplicate indexation
// from irrelevant query-parameter combinations.
export async function generateMetadata({ searchParams }: { searchParams: SearchParams }): Promise<Metadata> {
  const categories = parseMultiParam(searchParams.category);
  const siteUrl = getSiteUrl();

  if (categories.length > 0) {
    const primaryCategory = categories[0];
    const canonical = `${siteUrl}/products?category=${encodeURIComponent(categories.join(","))}`;
    return {
      title: `${primaryCategory} — Buy Construction Materials Online`,
      description: `Compare live prices from verified suppliers for ${categories.join(", ")} on Buildohub — India's B2B construction material procurement marketplace.`,
      alternates: { canonical },
    };
  }

  return {
    title: "Browse Materials",
    description: "Compare live prices from verified suppliers across cement, TMT bars, and more construction materials on Buildohub.",
    alternates: { canonical: `${siteUrl}/products` },
  };
}

function normalizeParam(value?: string | string[]) {
  return Array.isArray(value) ? value[0] : value;
}

function parseMultiParam(value?: string | string[]): string[] {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value.flatMap((item) => item.split(",")).map((s) => s.trim()).filter(Boolean);
  }
  return value.split(",").map((s) => s.trim()).filter(Boolean);
}

function parseNumber(value?: string) {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

const DIMENSION_REGEX = /\b(\d+(?:\.\d+)?)\s*(mm|cm|m|inch|in|ft)\b/gi;

function extractDimensions(text: string): string[] {
  const found = new Set<string>();
  let match: RegExpExecArray | null;
  DIMENSION_REGEX.lastIndex = 0;
  while ((match = DIMENSION_REGEX.exec(text)) !== null) {
    found.add(`${match[1]}${match[2].toLowerCase()}`);
  }
  return Array.from(found);
}

const SEARCH_SYNONYMS: Record<string, string[]> = {
  steel: ["steel", "tmt", "rebar", "bar"],
  tmt: ["tmt", "steel", "rebar"],
  rebar: ["rebar", "tmt", "steel"],
  cement: ["cement", "opc", "ppc"],
  sand: ["sand", "msand", "m-sand", "psand", "p-sand"],
  msand: ["msand", "m-sand", "sand"],
  aggregates: ["aggregates", "aggregate", "jelly", "metal"],
};

function matchesSearchQuery(
  listing: {
    name: string;
    category: string;
    grade?: string | null;
    brand?: string | null;
    description?: string | null;
    unit?: string | null;
  },
  rawQuery: string
): boolean {
  const raw = `${listing.name} ${listing.category} ${listing.grade ?? ""} ${listing.brand ?? ""} ${listing.description ?? ""} ${listing.unit ?? ""}`.toLowerCase();
  // Normalize "8 mm" -> "8mm" and "8mm" -> "8 mm" in haystack so both match
  const normalizedHaystack = `${raw} ${raw.replace(/(\d+(?:\.\d+)?)\s+(mm|cm|m|inch|in|ft)\b/gi, "$1$2")}`;
  const tokens = rawQuery
    .toLowerCase()
    .trim()
    .replace(/(\d+(?:\.\d+)?)\s+(mm|cm|m|inch|in|ft)\b/gi, "$1$2")
    .split(/\s+/)
    .filter(Boolean);

  if (tokens.length === 0) return true;

  return tokens.every((token) => {
    const variants = SEARCH_SYNONYMS[token] ?? [token];
    return variants.some((v) => normalizedHaystack.includes(v));
  });
}

// UF-02: Material Discovery — FR-04 Faceted Search & Browse
export default async function ProductsPage({ searchParams }: { searchParams: SearchParams }) {
  const q = normalizeParam(searchParams.q);
  const categories = parseMultiParam(searchParams.category);
  const brands = parseMultiParam(searchParams.brand);
  const dimensions = parseMultiParam((searchParams as Record<string, string | string[] | undefined>).dimension);
  const minPriceRaw = normalizeParam(searchParams.minPrice);
  const maxPriceRaw = normalizeParam(searchParams.maxPrice);
  const sort = normalizeParam(searchParams.sort) ?? "price_asc";

  const minPrice = parseNumber(minPriceRaw);
  const maxPrice = parseNumber(maxPriceRaw);
  const [allListings, disabledCategories, disabledProducts] = await Promise.all([
    getSupplierListings(),
    prisma.category.findMany({
      where: { isOrderable: false },
      select: { name: true },
    }).catch(() => []),
    prisma.product.findMany({
      where: { isOrderable: false },
      select: { id: true, name: true },
    }).catch(() => []),
  ]);

  const disabledCategoryNames = new Set(
    disabledCategories.map((c) => (c.name || "").trim().toLowerCase())
  );
  const disabledProductIds = new Set(disabledProducts.map((p) => p.id));
  const disabledProductNames = new Set(
    disabledProducts.map((p) => (p.name || "").trim().toLowerCase())
  );

  let filtered = allListings.filter(
    (listing) =>
      listing.active &&
      (listing as any).isOrderable !== false &&
      (listing as any).categoryOrderable !== false &&
      !disabledCategoryNames.has((listing.category || "").trim().toLowerCase()) &&
      !disabledProductIds.has(listing.id) &&
      !disabledProductNames.has((listing.name || "").trim().toLowerCase())
  );

  // Category/Brand cross-filter dependency data (BUG fix): a lightweight
  // {category, brand} pair list derived from the *full* active listings
  // set (before category/brand narrowing below), passed to ProductFilters
  // so it can compute which brands are valid for a selected category and
  // vice versa, and disable the options that don't apply.
  const listingFacets = filtered.map((listing) => ({
    category: listing.category,
    brand: listing.brand ?? "",
  }));

  // Collapse cross-supplier duplicate listings for the same canonical
  // product into a single card, priced at the group's lowest price
  // (headlinePrice) — fixes the Display bug from the cross-supplier price
  // resolution spec. Done BEFORE search/filter/sort so those operate on the
  // already-deduped, headline-priced representative listings.
  filtered = dedupeByCanonicalGroup(filtered);

  // Collect dimension options from all deduped listings before filtering
  const dimensionSet = new Set<string>();
  for (const listing of filtered) {
    for (const dim of extractDimensions(`${listing.name} ${listing.grade ?? ""} ${listing.description ?? ""}`)) {
      dimensionSet.add(dim);
    }
  }
  const dimensionOptions = Array.from(dimensionSet).sort((a, b) => {
    const numA = parseFloat(a);
    const numB = parseFloat(b);
    return numA !== numB ? numA - numB : a.localeCompare(b);
  });

  if (q) {
    filtered = filtered.filter((listing) => matchesSearchQuery(listing, q));
  }

  // Multi-Select Dimension Filter
  if (dimensions.length > 0) {
    const lowerDims = dimensions.map((d) => d.toLowerCase().replace(/\s+/g, ""));
    filtered = filtered.filter((listing) => {
      const listingDims = extractDimensions(`${listing.name} ${listing.grade ?? ""} ${listing.description ?? ""}`);
      return lowerDims.some((d) => listingDims.includes(d));
    });
  }

  // Multi-Select Category Filter: Category = A OR Category = B
  if (categories.length > 0) {
    const lowerCategories = categories.map((c) => c.toLowerCase());
    filtered = filtered.filter((listing) => {
      const listingCategory = listing.category.toLowerCase();
      return lowerCategories.some((cat) => listingCategory.includes(cat) || cat === listingCategory);
    });
  }

  // Multi-Select Brand Filter: Brand = A OR Brand = B
  if (brands.length > 0) {
    const lowerBrands = brands.map((b) => b.toLowerCase());
    filtered = filtered.filter((listing) => {
      const listingBrand = (listing.brand ?? "").toLowerCase();
      return lowerBrands.includes(listingBrand);
    });
  }


  if (minPrice !== undefined || maxPrice !== undefined) {
    filtered = filtered.filter((listing) => {
      const price = parseListingPrice(listing.price);
      if (minPrice !== undefined && price < minPrice) return false;
      if (maxPrice !== undefined && price > maxPrice) return false;
      return true;
    });
  }

  // BUG-04 fix: the sort dropdown previously had no branch for "newest"
  // (the third <option> in ProductFilters.tsx), so selecting it silently did
  // nothing — the list stayed in whatever order dedupe/filter left it in.
  // Now every option offered in the UI has an explicit, working sort:
  // - price_asc / price_desc: numeric compare on the parsed listing price.
  // - newest: sort by the listing's `updatedAt` timestamp (now exposed by
  //   getPublicSupplierListings(), which already queries `orderBy:
  //   { updatedAt: "desc" }`) descending, so the most recently
  //   created/updated listings surface first regardless of upstream order.
  if (sort === "price_desc") {
    filtered.sort((a, b) => parseListingPrice(b.price) - parseListingPrice(a.price));
  } else if (sort === "price_asc") {
    filtered.sort((a, b) => parseListingPrice(a.price) - parseListingPrice(b.price));
  } else if (sort === "newest") {
    filtered.sort((a, b) => {
      const aTime = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
      const bTime = b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
      return bTime - aTime;
    });
  }


  if (filtered.length === 0 && q) {
    redirect(`/sourcing?q=${encodeURIComponent(q)}`);
  }

  // P0 fix (Phase 9): previously every card was given a fabricated
  // `rating: 4.6` and `change: 0` ("↑ 0% today") with no underlying data
  // source — there is no ratings/day-over-day pricing feed wired into this
  // page. Replaced with a truthful, data-backed value: the number of
  // suppliers actually quoting this canonical product (from
  // `groupedListingIds`, populated by dedupeByCanonicalGroup()/the
  // cross-supplier resolution in apps/supplier/lib/supplier-data.ts).
  const cardProducts = filtered.map((listing) => {
    let cardImage = listing.images && listing.images.length > 0 ? listing.images[0] : undefined;
    if (!cardImage) {
      cardImage = getProductImage({ category: listing.category, brand: listing.brand, name: listing.name });
    }
    return {
      slug: listing.id,
      name: listing.name,
      description: listing.description ?? undefined,
      price: parseListingPrice(listing.price),
      minPrice: listing.minPrice ?? undefined,
      maxPrice: listing.maxPrice ?? undefined,
      // "Starting from ₹Xxx" PLP display price — see lib/listings.ts doc
      // comment / apps/supplier/lib/resolution.ts resolveMinimumDisplayPrice().
      startingPrice: listing.startingPrice ?? undefined,
      unit: listing.unit,
      supplier: "Verified Supplier",
      supplierCount: listing.supplierCount ?? listing.groupedListingIds?.length ?? 1,
      image: cardImage,
      category: listing.category,
    };
  });


  // P2-C — the category name in the crumb must be the real, admin-configured
  // Category name (matching what the filter/link actually uses), not the raw
  // free-text query param, so it stays accurate even if a user hand-edits
  // the URL with different casing.
  const primaryCategory = categories.length > 0 ? categories[0] : undefined;
  const matchedCategoryName =
    primaryCategory && filtered.length > 0
      ? filtered.find((l) => l.category.toLowerCase().includes(primaryCategory.toLowerCase()))?.category ?? primaryCategory
      : primaryCategory;
  const breadcrumbItems = matchedCategoryName ? categoryBreadcrumbs(matchedCategoryName) : catalogueBreadcrumbs();

  return (
    <div className="space-y-4">
      {/* P2-D — BreadcrumbList JSON-LD, derived from the exact same
          breadcrumbItems the visible <Breadcrumbs> renders (single source
          of truth, see lib/breadcrumbs.ts / lib/json-ld.ts). */}
      <script
        type="application/ld+json"
        // eslint-disable-next-line react/no-danger
        dangerouslySetInnerHTML={{ __html: JSON.stringify(buildBreadcrumbJsonLd(breadcrumbItems)) }}
      />
      <Breadcrumbs items={breadcrumbItems} />
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold text-slate-900">Browse Materials</h1>
        <span className="text-sm text-slate-400">{cardProducts.length} live listings from suppliers</span>
      </div>

      {/* Filters — a single horizontal line directly below the persistent
          header search bar, in the space left by the removed duplicate
          search input. Category, Brand, Price range, and Sort all sit on
          one row (wrapping on narrow screens). Sticky so it stays visible
          alongside the header search bar while scrolling the product grid. */}
      <div className="sticky top-[88px] z-20">
        <ProductFilters
          selectedCategory={categories}
          selectedBrand={brands}
          selectedDimension={dimensions}
          dimensionOptions={dimensionOptions}
          minPrice={minPriceRaw}
          maxPrice={maxPriceRaw}
          q={q}
          sort={sort}
          listingFacets={listingFacets}
        />

      </div>


      {/* Products grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {cardProducts.map((product: any) => (
          <ProductCard key={product.slug} product={product} />
        ))}
        {cardProducts.length === 0 ? (
          <div className="panel p-8 text-center text-sm text-slate-500 sm:col-span-2 lg:col-span-3">
            No products found for the selected filters.
          </div>
        ) : null}
      </div>
    </div>
  );
}
