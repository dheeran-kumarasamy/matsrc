"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { MarketScrollItem, MarketScrollTierTone } from "@/lib/market-scroller";

const REFRESH_INTERVAL_MS = 30_000;

const TONE_STYLES: Record<
  MarketScrollTierTone,
  {
    card: string;
    badge: string;
    tierPill: string;
    bar: string;
    cta: string;
  }
> = {
  urgent: {
    card: "border-amber-400/50 bg-gradient-to-br from-amber-500/20 via-slate-900 to-slate-900 hover:border-amber-300/80",
    badge: "bg-amber-400 text-slate-950",
    tierPill: "bg-amber-400/15 text-amber-200 border border-amber-400/30",
    bar: "bg-amber-400",
    cta: "text-amber-300",
  },
  untapped: {
    card: "border-rose-400/45 bg-gradient-to-br from-rose-500/15 via-slate-900 to-slate-900 hover:border-rose-300/75",
    badge: "bg-rose-500/25 text-rose-200 border border-rose-400/30",
    tierPill: "bg-rose-500/15 text-rose-200 border border-rose-400/30",
    bar: "bg-rose-400",
    cta: "text-rose-300",
  },
  upside: {
    card: "border-amber-400/35 bg-slate-900/95 hover:border-amber-300/70",
    badge: "bg-amber-400/20 text-amber-200 border border-amber-400/30",
    tierPill: "bg-amber-400/15 text-amber-200 border border-amber-400/25",
    bar: "bg-amber-400",
    cta: "text-amber-300",
  },
  growing: {
    card: "border-sky-400/35 bg-slate-900/95 hover:border-sky-300/70",
    badge: "bg-sky-400/20 text-sky-200 border border-sky-400/30",
    tierPill: "bg-sky-400/15 text-sky-200 border border-sky-400/25",
    bar: "bg-sky-400",
    cta: "text-sky-300",
  },
  leader: {
    card: "border-emerald-400/45 bg-gradient-to-br from-emerald-500/15 via-slate-900 to-slate-900 hover:border-emerald-300/75",
    badge: "bg-emerald-400/20 text-emerald-200 border border-emerald-400/30",
    tierPill: "bg-emerald-400/15 text-emerald-200 border border-emerald-400/30",
    bar: "bg-emerald-400",
    cta: "text-emerald-300",
  },
};

function TickerChip({ item }: { item: MarketScrollItem }) {
  const tone = TONE_STYLES[item.tierTone];

  return (
    <Link
      href={item.href}
      className={`group inline-flex min-w-[330px] shrink-0 flex-col justify-between gap-2 rounded-xl border px-4 py-2.5 shadow-sm transition-all duration-150 focus:outline-none focus:ring-2 focus:ring-amber-400/70 ${tone.card}`}
    >
      {/* Top row: Badge + Headline + Action CTA */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className={`rounded px-1.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wider ${tone.badge}`}>
            {item.badge}
          </span>
          <span className="text-xs font-semibold text-slate-200">{item.headline}</span>
        </div>

        <span className={`text-[11px] font-bold transition-transform group-hover:translate-x-0.5 ${tone.cta}`}>
          {item.ctaLabel}
        </span>
      </div>

      {/* Middle row: Gap / Value highlight + Tier pill */}
      <div className="flex items-baseline justify-between gap-4">
        <div className="flex items-baseline gap-2.5">
          <span className="text-sm font-extrabold tracking-tight text-white tabular-nums">{item.primaryValue}</span>
          <span className="text-xs text-slate-300">{item.subValue}</span>
        </div>

        {item.tierLabel ? (
          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${tone.tierPill}`}>
            {item.tierLabel}
          </span>
        ) : null}
      </div>

      {/* Bottom share/milestone progress bar */}
      {item.sharePercent !== null ? (
        <div className="h-1 w-full overflow-hidden rounded-full bg-slate-800/90">
          <div
            className={`h-full rounded-full transition-all ${tone.bar}`}
            style={{ width: `${Math.max(4, item.sharePercent)}%` }}
          />
        </div>
      ) : null}
    </Link>
  );
}

type Props = {
  initialItems: MarketScrollItem[];
};

export function MarketScroller({ initialItems }: Props) {
  const [items, setItems] = useState<MarketScrollItem[]>(initialItems);
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  const trackRef = useRef<HTMLDivElement>(null);
  const animRef = useRef<Animation | null>(null);

  // Refresh data every 30 s
  useEffect(() => {
    const id = setInterval(async () => {
      try {
        const res = await fetch("/api/supplier/market-scroll", { cache: "no-store" });
        if (res.ok) {
          const fresh: MarketScrollItem[] = await res.json();
          if (fresh.length > 0) setItems(fresh);
        }
      } catch {
        // silently ignore network errors during refresh
      }
    }, REFRESH_INTERVAL_MS);
    return () => clearInterval(id);
  }, []);

  // Continuous CSS scroll animation — restarts if items change
  useEffect(() => {
    const track = trackRef.current;
    if (!track || items.length === 0) return;

    animRef.current?.cancel();

    const totalWidth = track.scrollWidth / 2; // because we duplicate items below
    const duration = Math.max(12_000, totalWidth * 20);

    const anim = track.animate(
      [{ transform: "translateX(0)" }, { transform: `translateX(-${totalWidth}px)` }],
      { duration, iterations: Infinity, easing: "linear" },
    );
    if (pausedRef.current) anim.pause();
    animRef.current = anim;

    return () => {
      anim.cancel();
    };
  }, [items]);

  // Pause seamlessly on hover or keyboard focus without resetting scroll position
  useEffect(() => {
    pausedRef.current = paused;
    const anim = animRef.current;
    if (!anim) return;
    if (paused) {
      anim.pause();
    } else {
      anim.play();
    }
  }, [paused]);

  if (items.length === 0) {
    return (
      <Link
        href="/listings/new"
        className="flex h-16 items-center justify-between rounded-xl border border-slate-800 bg-slate-950 px-5 text-sm text-slate-300 shadow-sm transition hover:border-amber-400/60"
      >
        <span>No market data yet — add active listings to unlock live Buildohub demand & open RFQs.</span>
        <span className="font-bold text-amber-300">Add listing →</span>
      </Link>
    );
  }

  // Duplicate items so the loop is seamless
  const doubled = [...items, ...items];

  return (
    <div
      className="relative overflow-hidden rounded-xl border border-slate-800 bg-slate-950 shadow-md"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      {/* Left fade (kept below SupplierHeader's dropdown stack) */}
      <div className="pointer-events-none absolute inset-y-0 left-0 z-10 w-28 bg-gradient-to-r from-slate-950 via-slate-950/90 to-transparent" />
      {/* Right fade */}
      <div className="pointer-events-none absolute inset-y-0 right-0 z-10 w-16 bg-gradient-to-l from-slate-950 to-transparent" />

      {/* Live badge (kept at z-20 per SupplierHeader sticky stacking contract) */}
      <div className="absolute inset-y-0 left-0 z-20 flex items-center px-3.5">
        <div className="flex items-center gap-2 rounded-lg border border-slate-700/80 bg-slate-900/95 px-2.5 py-1.5 shadow">
          <span className="relative flex h-2 w-2">
            <span
              className={`absolute inline-flex h-full w-full rounded-full ${
                paused ? "bg-amber-400" : "animate-ping bg-emerald-400 opacity-75"
              }`}
            />
            <span className={`relative inline-flex h-2 w-2 rounded-full ${paused ? "bg-amber-400" : "bg-emerald-400"}`} />
          </span>
          <span className="text-[10px] font-extrabold uppercase tracking-widest text-slate-100">
            {paused ? "PAUSED" : "LIVE PULSE"}
          </span>
        </div>
      </div>

      <div className="flex items-center py-3 pl-32 pr-4">
        <div ref={trackRef} className="flex gap-3.5 whitespace-nowrap will-change-transform">
          {doubled.map((item, i) => (
            <TickerChip key={`${item.id}-${i}`} item={item} />
          ))}
        </div>
      </div>
    </div>
  );
}
