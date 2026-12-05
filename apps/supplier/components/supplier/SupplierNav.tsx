"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Menu, X } from "lucide-react";

export const SUPPLIER_NAV_LINKS = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/listings", label: "Listings" },
  { href: "/orders", label: "Orders" },
  { href: "/rfqs", label: "RFQs" },
  { href: "/reports/market-intelligence", label: "Market Intelligence" },
  { href: "/purchase-orders", label: "Purchase Orders" },
  { href: "/onboarding", label: "Onboarding" },
  { href: "/profile", label: "Profile & KYC" },
] as const;

export function isSupplierNavActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

function SupplierNavLinks({
  pathname,
  onNavigate,
}: {
  pathname: string;
  onNavigate?: () => void;
}) {
  return (
    <nav aria-label="Supplier navigation" className="space-y-1">
      {SUPPLIER_NAV_LINKS.map((link) => {
        const active = isSupplierNavActive(pathname, link.href);
        return (
          <Link
            key={link.href}
            href={link.href}
            onClick={onNavigate}
            className={`flex min-h-[44px] items-center rounded-lg px-3 py-2 text-sm font-semibold transition ${
              active ? "bg-blue-50 text-blue-700" : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            {link.label}
          </Link>
        );
      })}
    </nav>
  );
}

// Mobile burger button + slide-over navigation drawer, mounted inside SupplierHeader.
// Hidden on `lg+` viewports where the persistent desktop sidebar is shown.
export function SupplierNavMobileTrigger() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!open) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Open navigation menu"
        aria-expanded={open}
        aria-controls="supplier-mobile-nav-drawer"
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-800 transition hover:bg-slate-100 lg:hidden"
      >
        <Menu size={20} />
      </button>

      {mounted && open
        ? createPortal(
            <div
              className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm lg:hidden"
              onClick={() => setOpen(false)}
            >
              <div
                id="supplier-mobile-nav-drawer"
                role="dialog"
                aria-modal="true"
                aria-label="Supplier navigation menu"
                className="flex h-full w-72 max-w-[85vw] flex-col bg-white shadow-2xl"
                onClick={(event) => event.stopPropagation()}
              >
                <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
                  <div className="flex items-center gap-2">
                    <span className="relative h-9 w-28 overflow-hidden rounded-md">
                      <Image src="/icons/logo-full.png" alt="Buildohub" fill className="object-contain" />
                    </span>
                    <span className="text-xs font-semibold text-slate-500">Supplier</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    aria-label="Close navigation menu"
                    className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                  >
                    <X size={18} />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-3">
                  <SupplierNavLinks pathname={pathname} onNavigate={() => setOpen(false)} />
                </div>
              </div>
            </div>,
            document.body
          )
        : null}
    </>
  );
}

// Primary desktop sidebar navigation for the Supplier Portal. Hidden below `lg`
// so mobile and tablet viewports use SupplierNavMobileTrigger instead of keeping
// a sticky 8-link sidebar stacked above page content.
export function SupplierNav() {
  const pathname = usePathname();

  return (
    <aside className="panel sticky top-4 hidden h-fit p-3 lg:block">
      <SupplierNavLinks pathname={pathname} />
    </aside>
  );
}
