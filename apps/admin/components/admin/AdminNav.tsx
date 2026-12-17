"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut } from "next-auth/react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { AdminMenuGroup } from "@/lib/rbac-shared";

type NavLink = { href: string; label: string; group?: AdminMenuGroup };

type AdminNavProps = {
  links: NavLink[];
  userName: string;
  role: string;
};

const GROUP_SECTIONS: Array<{ key: Exclude<AdminMenuGroup, "overview">; title: string }> = [
  { key: "supplier", title: "Supplier" },
  { key: "buyer", title: "Buyer" },
  { key: "admin", title: "Admin" },
];

function AdminNavPanel({
  links,
  userName,
  role,
  navLabel,
  onNavigate,
}: AdminNavProps & {
  navLabel: string;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const isLinkActive = (href: string) =>
    pathname === href || pathname.startsWith(`${href}/`);

  const overviewLinks = links.filter((link) => (link.group ?? "admin") === "overview");
  const groupedSections = GROUP_SECTIONS.map((section) => ({
    ...section,
    items: links.filter((link) => (link.group ?? "admin") === section.key),
  })).filter((section) => section.items.length > 0);

  const toggleSection = (key: string) => {
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const renderNavLink = (link: NavLink) => {
    const active = isLinkActive(link.href);
    return (
      <Link
        key={link.href}
        href={link.href}
        onClick={onNavigate}
        className={`flex min-h-[40px] items-center rounded-lg px-3 py-2 text-sm font-semibold transition ${
          active ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"
        }`}
      >
        {link.label}
      </Link>
    );
  };

  return (
    <>
      <div className="mt-4 shrink-0 rounded-xl border border-slate-200 bg-slate-50 p-3">
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">Signed in as</p>
        <p className="mt-1 truncate text-sm font-bold text-slate-900">{userName}</p>
        <p className="mt-1 inline-flex rounded-full bg-slate-900 px-2 py-0.5 text-[10px] font-bold text-white">
          {role === "SUPER_ADMIN" ? "Super Admin" : "Admin"}
        </p>
      </div>

      <nav aria-label={navLabel} className="mt-4 flex-1 space-y-4 overflow-y-auto pr-1">
        {overviewLinks.length > 0 ? (
          <div className="space-y-1">{overviewLinks.map(renderNavLink)}</div>
        ) : null}

        {groupedSections.map((section) => {
          const hasActiveItem = section.items.some((item) => isLinkActive(item.href));
          const isOpen = hasActiveItem || !collapsed[section.key];

          return (
            <div key={section.key} className="border-t border-slate-200/80 pt-3">
              <button
                type="button"
                onClick={() => toggleSection(section.key)}
                aria-expanded={isOpen}
                className="flex w-full items-center justify-between px-3 py-1 text-left text-[11px] font-bold uppercase tracking-[0.14em] text-slate-400 transition hover:text-slate-700"
              >
                <span>{section.title}</span>
                <span className="text-xs font-semibold leading-none">{isOpen ? "−" : "+"}</span>
              </button>

              {isOpen ? <div className="mt-1.5 space-y-1">{section.items.map(renderNavLink)}</div> : null}
            </div>
          );
        })}
      </nav>

      <button
        type="button"
        onClick={() => {
          onNavigate?.();
          void signOut({ callbackUrl: "/sign-in" });
        }}
        className="mt-4 w-full shrink-0 rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100"
      >
        Sign Out
      </button>
    </>
  );
}

/** Mobile burger button and slide-over navigation drawer for viewports below `lg`. */
export function AdminNavMobileTrigger({ links, userName, role }: AdminNavProps) {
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
        aria-controls="admin-mobile-nav-drawer"
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-800 transition hover:bg-slate-100 lg:hidden"
      >
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <line x1="4" y1="6" x2="20" y2="6" />
          <line x1="4" y1="12" x2="20" y2="12" />
          <line x1="4" y1="18" x2="20" y2="18" />
        </svg>
      </button>

      {mounted && open
        ? createPortal(
            <div
              className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm lg:hidden"
              onClick={() => setOpen(false)}
            >
              <div
                id="admin-mobile-nav-drawer"
                role="dialog"
                aria-modal="true"
                aria-label="Admin navigation menu"
                className="flex h-full w-72 max-w-[85vw] flex-col bg-white p-4 shadow-2xl"
                onClick={(event) => event.stopPropagation()}
              >
                <div className="flex shrink-0 items-center justify-between border-b border-slate-200 pb-3">
                  <Link
                    href="/dashboard"
                    onClick={() => setOpen(false)}
                    className="flex items-center gap-2 rounded-md hover:opacity-90"
                  >
                    <span className="relative h-9 w-28 overflow-hidden rounded-md">
                      <Image src="/icons/logo-full.png" alt="Buildohub" fill className="object-contain" />
                    </span>
                    <span className="text-xs font-semibold text-slate-500">Admin</span>
                  </Link>
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    aria-label="Close navigation menu"
                    className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                  >
                    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                      <line x1="18" y1="6" x2="6" y2="18" />
                      <line x1="6" y1="6" x2="18" y2="18" />
                    </svg>
                  </button>
                </div>

                <div className="flex min-h-0 flex-1 flex-col">
                  <AdminNavPanel
                    links={links}
                    userName={userName}
                    role={role}
                    navLabel="Mobile Admin Navigation"
                    onNavigate={() => setOpen(false)}
                  />
                </div>
              </div>
            </div>,
            document.body
          )
        : null}
    </>
  );
}

/** Primary desktop sidebar navigation for the Admin Portal; hidden below `lg`. */
export function AdminNav({ links, userName, role }: AdminNavProps) {
  return (
    <aside className="panel sticky top-4 hidden max-h-[calc(100vh-2rem)] flex-col p-4 lg:flex">
      <Link
        href="/dashboard"
        className="relative block h-20 w-full shrink-0 overflow-hidden rounded-xl bg-white p-3 transition hover:opacity-90"
      >
        <Image src="/icons/logo-full.png" alt="Buildohub" fill className="object-contain" priority />
      </Link>

      <AdminNavPanel
        links={links}
        userName={userName}
        role={role}
        navLabel="Admin Navigation"
      />
    </aside>
  );
}