"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Search } from "lucide-react";

// BUG-03 fix: this floating "Browse Materials" shortcut previously rendered
// unconditionally inside app/(builder)/layout.tsx, so it appeared even on
// the Browse Materials page (/products) itself — redundant/overlapping
// with the page the user is already on. Hidden only on the exact /products
// list route; still shown on product detail pages (/products/[slug]) and
// every other builder route, matching the ticket's "shouldn't show on the
// Browse Products page itself" requirement.
export default function FloatingBrowseLink() {
  const pathname = usePathname();

  // /newdashboard previously had its own separate inline "Browse Materials"
  // button (added under a misreading of a later request), which duplicated
  // this shortcut and has since been removed — so this floating button is
  // now the one and only Browse Materials control on /newdashboard again,
  // same as every other builder route.
  if (pathname === "/products") {
    return null;
  }

  return (
    <Link
      href="/products"
      aria-label="Browse Materials"
      className="posh-btn-solid group fixed bottom-6 right-6 z-40 flex h-11 min-w-[44px] items-center justify-center rounded-full px-3 text-sm font-medium shadow-lg transition-all duration-200 hover:px-5 focus-visible:px-5"
    >
      <Search size={18} className="shrink-0" />
      <span className="max-w-0 overflow-hidden whitespace-nowrap opacity-0 transition-all duration-200 group-hover:ml-2 group-hover:max-w-[160px] group-hover:opacity-100 group-focus-visible:ml-2 group-focus-visible:max-w-[160px] group-focus-visible:opacity-100">
        Browse Materials
      </span>
    </Link>
  );
}
