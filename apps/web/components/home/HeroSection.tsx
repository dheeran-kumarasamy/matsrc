import Link from "next/link";

// Hero — Charcoal / Olive / White redesign:
// - Single-line headline "Procurement made easy" (charcoal + olive italic
//   lowercase "made easy"), sized down + wider letter spacing per the latest
//   design pass
// - Background photograph at ~50% less overlay strength than before, so the
//   image reads as a real visual element instead of a faded backdrop
// - "Get started for Free" (olive) + "Browse materials" (charcoal) now sit
//   as a compact button row directly below the search bar
// - min-h-[80vh] removed in favour of content-driven padding so the large
//   empty gap below the CTAs/trust bar (previously caused by vertically
//   centering short content inside an 80vh box) is eliminated instead of
//   masked with negative margins
export default function HeroSection() {
  return (
    <section
      className="relative flex items-center overflow-hidden"
      style={{ background: "var(--posh-bg)" }}
    >
      {/* Hero background photograph. Opacity increased from 75% to 95%
          (i.e. made 20 percentage points less transparent) so the image
          reads more strongly, while the gradient below still keeps the
          centered content readable. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/images/hero.jpg"
        alt="Construction site background with cement bags, steel rebar, and tower cranes"
        width={1920}
        height={1200}
        className="absolute inset-0 h-full w-full object-cover opacity-95"
      />

      {/* Soft gradient overlay: strong on the left/center for text legibility,
          smoothly transitioning to 0.12 on the right so the steel rebars remain clear. */}
      <div
        className="absolute inset-0"
        style={{
          background:
            "linear-gradient(90deg, rgba(248,250,252,0.88) 0%, rgba(248,250,252,0.84) 35%, rgba(248,250,252,0.68) 60%, rgba(248,250,252,0.35) 80%, rgba(248,250,252,0.12) 100%)",
        }}
      />

      {/* Content — centered, tighter vertical rhythm. Bottom padding is
          deliberately small so the CTAs sit close to the Verified Suppliers
          trust bar immediately below. */}
      <div className="relative mx-auto flex w-full max-w-4xl flex-col items-center px-6 pb-6 pt-16 text-center md:px-10 md:pb-8">
        {/* Gradual overlay behind text area — strongly reduces hero picture visibility behind headline & paragraph for maximum text legibility while smoothly fading out */}
        <div
          className="pointer-events-none absolute left-1/2 top-4 -z-10 h-80 w-full max-w-4xl -translate-x-1/2 rounded-full blur-2xl"
          style={{
            background:
              "radial-gradient(ellipse 75% 75% at 50% 40%, rgba(248, 250, 252, 0.98) 0%, rgba(248, 250, 252, 0.85) 55%, rgba(248, 250, 252, 0) 90%)",
          }}
        />

        {/* Eyebrow */}
        <p
          className="mb-6 text-xs font-bold uppercase tracking-[0.35em]"
          style={{ color: "var(--posh-olive)" }}
        >
          Materials · India
        </p>

        {/* Main headline — "Procurement made easy" */}
        <h1
          className="max-w-full whitespace-normal font-extrabold leading-[1.15] md:whitespace-nowrap"
          style={{ fontSize: "clamp(1.35rem, 1.05rem + 1.4vw, 2.25rem)", letterSpacing: "0.012em" }}
        >
          <span style={{ color: "var(--posh-fg)" }}>Procurement </span>
          <span className="italic lowercase" style={{ color: "var(--posh-olive)" }}>made easy</span>
        </h1>

        <p
          className="mt-6 max-w-xl text-base font-medium leading-relaxed md:text-lg"
          style={{ color: "var(--posh-fg)" }}
        >
          Live prices, verified suppliers, and tracked deliveries — one place
          to procure steel across Tamilnadu.
        </p>

        {/* Search bar */}
        <form
          action="/products"
          method="GET"
          role="search"
          className="mt-8 flex w-full max-w-2xl items-center gap-2 overflow-hidden rounded-2xl border bg-white p-2"
          style={{ borderColor: "var(--posh-border)", boxShadow: "var(--posh-shadow-elevated)" }}
        >
          <input
            type="search"
            name="q"
            aria-label="Search materials, suppliers or grades"
            placeholder="Search cement, TMT bars, aggregates…"
            className="min-h-[48px] w-full min-w-0 flex-1 rounded-xl border-0 bg-transparent px-3 text-sm outline-none sm:px-4"
            style={{ color: "var(--posh-fg)" }}
          />
          <button
            type="submit"
            className="posh-btn-olive flex min-h-[48px] shrink-0 items-center justify-center rounded-xl px-4 text-sm font-bold sm:px-6"
          >
            Search
          </button>
        </form>

        {/* CTA row — "Get started for Free" (olive) + "Browse materials"
            (charcoal), directly below the search bar, sized to fit their
            text rather than stretching full-width. */}
        <div className="mt-4 flex w-full max-w-2xl flex-wrap items-center justify-center gap-3">
          <Link
            href="/auth/register"
            className="posh-btn-olive inline-flex items-center justify-center rounded-md px-5 py-2.5 text-sm font-semibold"
          >
            Get started for Free
          </Link>
          <Link
            href="/products"
            className="posh-btn-olive inline-flex items-center justify-center rounded-md px-5 py-2.5 text-sm font-semibold"
          >
            Browse materials
          </Link>
        </div>
      </div>
    </section>
  );
}

