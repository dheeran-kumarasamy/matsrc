"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight, Search, Sparkles, Tag } from "lucide-react";

type ListingSuggestionSource = {
  id: string;
  name: string;
  category: string;
  brand: string;
  unit: string;
  grade: string;
};

type SuggestionItem = {
  id: string;
  label: string;
  subtitle?: string;
  href: string;
  kind: "product" | "dimension" | "brand" | "category" | "ai";
  queryText: string;
};

// Module-level cache shared across Hero, Header, and Mobile Drawer search bars
// so the catalogue suggestions are fetched at most once per page session.
let cachedListings: ListingSuggestionSource[] | null = null;
let inflightListings: Promise<ListingSuggestionSource[]> | null = null;

const SUGGESTION_SYNONYMS: Record<string, string[]> = {
  steel: ["steel", "tmt", "rebar", "bar"],
  tmt: ["tmt", "steel", "rebar"],
  rebar: ["rebar", "tmt", "steel"],
  cement: ["cement", "opc", "ppc"],
  sand: ["sand", "msand", "m-sand", "psand", "p-sand"],
};

const DIMENSION_RE = /\b(\d+(?:\.\d+)?)\s*(mm|cm|m|inch|in|ft)\b/gi;

const AI_QUICK_PROMPTS = [
  "8mm steel 2 tonnes in Coimbatore",
  "8mm 100kg and 10mm 500kg",
];

function extractSizes(text: string): string[] {
  const sizes = new Set<string>();
  DIMENSION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = DIMENSION_RE.exec(text)) !== null) {
    sizes.add(`${match[1]}${match[2].toLowerCase()}`);
  }
  return Array.from(sizes);
}

function loadSuggestions(): Promise<ListingSuggestionSource[]> {
  if (cachedListings) return Promise.resolve(cachedListings);
  if (inflightListings) return inflightListings;
  inflightListings = fetch("/api/proxy/public/listings", { cache: "no-store" })
    .then(async (res) => {
      if (!res.ok) return [];
      const data = (await res.json()) as ListingSuggestionSource[];
      cachedListings = Array.isArray(data) ? data : [];
      return cachedListings;
    })
    .catch(() => [])
    .finally(() => {
      inflightListings = null;
    });
  return inflightListings;
}

function matchesTokens(haystack: string, rawQuery: string): boolean {
  const normalizedHaystack = `${haystack} ${haystack.replace(/(\d+(?:\.\d+)?)\s+(mm|cm|m|inch|in|ft)\b/gi, "$1$2")}`.toLowerCase();
  const tokens = rawQuery
    .toLowerCase()
    .trim()
    .replace(/(\d+(?:\.\d+)?)\s+(mm|cm|m|inch|in|ft)\b/gi, "$1$2")
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return true;
  return tokens.every((tok) => {
    const variants = SUGGESTION_SYNONYMS[tok] ?? [tok];
    return variants.some((v) => normalizedHaystack.includes(v));
  });
}

type Variant = "hero" | "header" | "drawer";

type Props = {
  variant?: Variant;
  className?: string;
  initialQuery?: string;
  onNavigate?: () => void;
};

export default function AiSearchBar({
  variant = "header",
  className = "",
  initialQuery = "",
  onNavigate,
}: Props) {
  const router = useRouter();
  const listboxId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);

  const [query, setQuery] = useState(initialQuery);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [listings, setListings] = useState<ListingSuggestionSource[]>(cachedListings ?? []);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    function handleOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
        setActiveIndex(-1);
      }
    }
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, []);

  function ensureLoaded() {
    if (cachedListings) {
      setListings(cachedListings);
      return;
    }
    setLoading(true);
    void loadSuggestions().then((data) => {
      setListings(data);
      setLoading(false);
    });
  }

  const suggestions = useMemo<SuggestionItem[]>(() => {
    const trimmed = query.trim();
    const out: SuggestionItem[] = [];

    // Unique sizes, brands, categories, and product names derived from real active listings.
    const sizeSet = new Set<string>();
    const brandMap = new Map<string, number>();
    const catMap = new Map<string, number>();
    const productMap = new Map<string, ListingSuggestionSource>();

    for (const item of listings) {
      for (const s of extractSizes(`${item.name} ${item.grade}`)) {
        sizeSet.add(s);
      }
      if (item.brand) brandMap.set(item.brand, (brandMap.get(item.brand) ?? 0) + 1);
      if (item.category) catMap.set(item.category, (catMap.get(item.category) ?? 0) + 1);
      const dedupeKey = item.name.trim().toLowerCase();
      if (!productMap.has(dedupeKey)) productMap.set(dedupeKey, item);
    }

    const sortedSizes = Array.from(sizeSet).sort((a, b) => parseFloat(a) - parseFloat(b));

    if (!trimmed) {
      // Empty focus state: show popular sizes from real catalogue + AI example prompts.
      for (const size of sortedSizes.slice(0, 4)) {
        out.push({
          id: `dim-${size}`,
          label: `${size} TMT steel`,
          subtitle: "Browse all brands",
          href: `/products?q=${encodeURIComponent(`${size} steel`)}`,
          kind: "dimension",
          queryText: `${size} steel`,
        });
      }
      for (const prompt of AI_QUICK_PROMPTS) {
        out.push({
          id: `ai-ex-${prompt}`,
          label: prompt,
          subtitle: "AI Sourcing Assistant",
          href: `/sourcing?q=${encodeURIComponent(prompt)}`,
          kind: "ai",
          queryText: prompt,
        });
      }
      return out;
    }

    // Matching dimension shortcuts (e.g. "8mm" -> "8mm TMT steel")
    for (const size of sortedSizes) {
      if (matchesTokens(`${size} steel tmt bar`, trimmed)) {
        out.push({
          id: `dim-${size}`,
          label: `${size} TMT steel`,
          subtitle: "All brands in catalogue",
          href: `/products?q=${encodeURIComponent(`${size} steel`)}`,
          kind: "dimension",
          queryText: `${size} steel`,
        });
        if (out.length >= 2) break;
      }
    }

    // Matching products (deduplicated by name)
    let productCount = 0;
    for (const item of productMap.values()) {
      const hay = `${item.name} ${item.category} ${item.brand} ${item.grade}`;
      if (matchesTokens(hay, trimmed)) {
        out.push({
          id: `prod-${item.id}`,
          label: item.name,
          subtitle: [item.brand, item.category].filter(Boolean).join(" · ") || undefined,
          href: `/products?q=${encodeURIComponent(item.name)}`,
          kind: "product",
          queryText: item.name,
        });
        productCount += 1;
        if (productCount >= 5) break;
      }
    }

    // Matching brands
    let brandCount = 0;
    for (const [brand] of brandMap.entries()) {
      if (matchesTokens(brand, trimmed)) {
        out.push({
          id: `brand-${brand}`,
          label: brand,
          subtitle: "Brand",
          href: `/products?brand=${encodeURIComponent(brand)}`,
          kind: "brand",
          queryText: brand,
        });
        brandCount += 1;
        if (brandCount >= 2) break;
      }
    }

    // Matching categories
    let catCount = 0;
    for (const [category] of catMap.entries()) {
      if (matchesTokens(category, trimmed)) {
        out.push({
          id: `cat-${category}`,
          label: category,
          subtitle: "Category",
          href: `/products?category=${encodeURIComponent(category)}`,
          kind: "category",
          queryText: category,
        });
        catCount += 1;
        if (catCount >= 2) break;
      }
    }

    // Always offer direct AI Sourcing Assistant as the last action row so the
    // user constantly sees AI assistance available (and automatically routed
    // when no direct catalogue products match).
    const hasDirectMatches = out.length > 0;
    out.push({
      id: "ai-direct",
      label: `Ask AI: "${trimmed}"`,
      subtitle: hasDirectMatches
        ? "Get multi-item quotes, site match & best landed cost"
        : "No exact listing yet — open AI Sourcing Assistant",
      href: `/sourcing?q=${encodeURIComponent(trimmed)}`,
      kind: "ai",
      queryText: trimmed,
    });

    return out;
  }, [listings, query]);

  function navigateTo(href: string, nextQuery?: string) {
    if (typeof nextQuery === "string") setQuery(nextQuery);
    setOpen(false);
    setActiveIndex(-1);
    onNavigate?.();
    router.push(href);
  }

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (activeIndex >= 0 && suggestions[activeIndex]) {
      const chosen = suggestions[activeIndex];
      navigateTo(chosen.href, chosen.queryText);
      return;
    }
    const trimmed = query.trim();
    setOpen(false);
    setActiveIndex(-1);
    onNavigate?.();
    router.push(trimmed ? `/products?q=${encodeURIComponent(trimmed)}` : "/products");
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (!open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      setOpen(true);
      ensureLoaded();
      return;
    }
    if (event.key === "Escape") {
      setOpen(false);
      setActiveIndex(-1);
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1 < suggestions.length ? prev + 1 : 0));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((prev) => (prev - 1 >= 0 ? prev - 1 : suggestions.length - 1));
    }
  }

  const placeholder =
    variant === "hero"
      ? "Search 8mm steel, cement, or ask AI…"
      : variant === "drawer"
        ? "Search materials or ask AI…"
        : "Search TMT bars, 8mm steel, or ask AI…";

  const formClasses =
    variant === "hero"
      ? "flex w-full items-center gap-2 rounded-2xl border bg-white p-2"
      : variant === "drawer"
        ? "relative flex w-full items-center gap-1.5 rounded-full border py-1.5 pl-3 pr-1.5"
        : "flex w-full items-center gap-2";

  const dropdownEl =
    open && (suggestions.length > 0 || loading) ? (
      <div
        id={listboxId}
        role="listbox"
        aria-label="Search suggestions"
        className={`${
          variant === "drawer" ? "mt-2" : "absolute left-0 right-0 top-full mt-2"
        } z-50 overflow-hidden rounded-2xl border border-slate-200 bg-white text-left shadow-xl`}
      >
        {loading && listings.length === 0 ? (
          <div className="px-4 py-3 text-xs text-slate-400">Loading suggestions…</div>
        ) : null}

        <ul className="max-h-80 divide-y divide-slate-100 overflow-y-auto py-1">
          {suggestions.map((item, idx) => {
            const isActive = idx === activeIndex;
            const isAi = item.kind === "ai";
            return (
              <li key={item.id} role="option" aria-selected={isActive}>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    // Prevent input blur before click navigation fires.
                    e.preventDefault();
                    navigateTo(item.href, item.queryText);
                  }}
                  onMouseEnter={() => setActiveIndex(idx)}
                  className={`flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors ${
                    isActive
                      ? "bg-slate-100"
                      : isAi
                        ? "bg-emerald-50/60 hover:bg-emerald-50"
                        : "hover:bg-slate-50"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    {isAi ? (
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[color:var(--posh-olive,#556b2f)]/15 text-[color:var(--posh-olive,#556b2f)]">
                        <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                    ) : item.kind === "brand" || item.kind === "category" ? (
                      <Tag className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                    ) : (
                      <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                    )}
                    <div className="min-w-0">
                      <div
                        className={`truncate text-sm ${
                          isAi ? "font-semibold text-slate-900" : "font-medium text-slate-800"
                        }`}
                      >
                        {item.label}
                      </div>
                      {item.subtitle ? (
                        <div className="truncate text-[11px] text-slate-500">{item.subtitle}</div>
                      ) : null}
                    </div>
                  </div>
                  <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-slate-300" aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>

        <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/80 px-4 py-1.5 text-[10px] text-slate-500">
          <span className="inline-flex items-center gap-1 font-medium">
            <Sparkles className="h-3 w-3 text-[color:var(--posh-olive,#556b2f)]" aria-hidden="true" />
            AI-assisted search — automatically switches to AI when no exact product matches
          </span>
        </div>
      </div>
    ) : null;

  return (
    <div
      ref={containerRef}
      className={`relative ${
        variant === "hero" ? "mt-8 w-full max-w-2xl" : variant === "drawer" ? "mt-4 w-full" : "flex-1 min-w-0"
      } ${className}`}
    >
      <form
        action="/products"
        method="GET"
        role="search"
        onSubmit={handleSubmit}
        className={formClasses}
        style={
          variant === "hero"
            ? { borderColor: "var(--posh-border)", boxShadow: "var(--posh-shadow-elevated)" }
            : variant === "drawer"
              ? {
                  borderColor: "var(--posh-border)",
                  background: "rgba(var(--posh-wash-rgb),0.06)",
                  color: "var(--posh-fg)",
                }
              : undefined
        }
      >
        {variant === "header" ? (
          <div className="relative flex min-w-0 flex-1 items-center">
            <span
              aria-hidden="true"
              title="AI-enabled search"
              className="pointer-events-none absolute left-2.5 inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider"
              style={{
                background: "rgba(107, 123, 74, 0.14)",
                color: "var(--posh-olive, #556b2f)",
              }}
            >
              <Sparkles className="h-3 w-3" />
              <span className="hidden sm:inline">AI</span>
            </span>
            <input
              type="search"
              name="q"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActiveIndex(-1);
                if (!open) setOpen(true);
                ensureLoaded();
              }}
              onFocus={() => {
                setOpen(true);
                ensureLoaded();
              }}
              onKeyDown={handleKeyDown}
              autoComplete="off"
              role="combobox"
              aria-expanded={open}
              aria-controls={listboxId}
              aria-autocomplete="list"
              placeholder={placeholder}
              aria-label="AI-enabled search for materials, suppliers or grades"
              className="posh-search-input pl-9 sm:pl-14"
            />
          </div>
        ) : (
          <>
            <span
              aria-hidden="true"
              title="AI-enabled search"
              className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-[10px] font-bold uppercase tracking-wider"
              style={{
                background: "rgba(107, 123, 74, 0.14)",
                color: "var(--posh-olive, #556b2f)",
              }}
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>AI</span>
            </span>
            <input
              type="search"
              name="q"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActiveIndex(-1);
                if (!open) setOpen(true);
                ensureLoaded();
              }}
              onFocus={() => {
                setOpen(true);
                ensureLoaded();
              }}
              onKeyDown={handleKeyDown}
              autoComplete="off"
              role="combobox"
              aria-expanded={open}
              aria-controls={listboxId}
              aria-autocomplete="list"
              aria-label="AI-enabled search for materials, suppliers or grades"
              placeholder={placeholder}
              className={
                variant === "hero"
                  ? "min-h-[48px] w-full min-w-0 flex-1 rounded-xl border-0 bg-transparent px-1 text-sm outline-none sm:px-2"
                  : "min-w-0 flex-1 bg-transparent py-1.5 text-sm outline-none"
              }
              style={{ color: "var(--posh-fg)" }}
            />
          </>
        )}

        {variant === "hero" ? (
          <button
            type="submit"
            className="posh-btn-olive flex min-h-[48px] shrink-0 items-center justify-center gap-1.5 rounded-xl px-4 text-sm font-bold sm:px-6"
          >
            <Sparkles className="hidden h-3.5 w-3.5 sm:inline" aria-hidden="true" />
            Search
          </button>
        ) : variant === "header" ? (
          <button type="submit" aria-label="Search" className="posh-search-btn flex items-center gap-1.5">
            <Search size={16} />
            <span className="hidden sm:inline">Search</span>
          </button>
        ) : (
          <button
            type="submit"
            aria-label="Search"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
            style={{ background: "var(--posh-olive, #556b2f)", color: "#ffffff" }}
          >
            <Search size={14} />
          </button>
        )}
      </form>

      {dropdownEl}
    </div>
  );
}

