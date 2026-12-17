import { AdminNav, AdminNavMobileTrigger } from "@/components/admin/AdminNav";
import { GlobalSearch } from "@/components/admin/GlobalSearch";
import { PendingActionsButton, type PendingActionItem } from "@/components/admin/PendingActionsButton";
import { MENU_CONFIG, requireAdminAccess } from "@/lib/rbac";
import { adminApiGet } from "@/lib/api";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const access = await requireAdminAccess();
  const canSeeReports =
    access.role === "SUPER_ADMIN" ||
    access.menus.includes("reports") ||
    access.menus.includes("orders") ||
    access.menus.includes("payments") ||
    access.menus.includes("supplier-invoices");
  const canSeeApprovals =
    access.role === "SUPER_ADMIN" ||
    access.menus.includes("approvals") ||
    access.menus.includes("supplier-invoices");
  const links = MENU_CONFIG.filter((menu) =>
    menu.key === "reports"
      ? canSeeReports
      : menu.key === "approvals"
        ? canSeeApprovals
        : access.menus.includes(menu.key)
  ).map((menu) => ({
    href: menu.href,
    label: menu.label,
    group: menu.group,
  }));

  // Real "N items need action" count — replaces the previous hardcoded "7"
  // (see PendingActionsButton.tsx's doc comment). Reuses the exact same
  // AdminDashboardService.getSummary() endpoint the Dashboard page already
  // calls; failure falls back to an empty/zero state rather than ever
  // showing a stale or fabricated count.
  const summary = await adminApiGet<{ pendingActionsCount: number; pendingActions: PendingActionItem[] }>(
    "/admin/dashboard"
  ).catch(() => ({ pendingActionsCount: 0, pendingActions: [] as PendingActionItem[] }));

  return (
    <div className="mx-auto grid min-h-screen max-w-7xl grid-cols-1 gap-4 p-4 lg:grid-cols-[280px_1fr]">
      <AdminNav
        links={links}
        userName={access.name || access.email || "Admin"}
        role={access.role}
      />
      <main className="min-w-0 space-y-4">
        <header className="panel flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="flex min-w-0 items-center gap-3">
            <AdminNavMobileTrigger
              links={links}
              userName={access.name || access.email || "Admin"}
              role={access.role}
            />
            <div className="min-w-0">
              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Risk, Compliance, Operations</p>
              <h2 className="truncate text-xl font-extrabold text-slate-950 sm:text-2xl">Admin Portal</h2>
            </div>
          </div>
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:gap-3">
            <GlobalSearch />
            <a
              href="/mfa/setup"
              className={`rounded-lg border px-3 py-1.5 text-xs font-bold ${
                access.mfaEnrolled
                  ? "border-slate-200 text-slate-700 hover:bg-slate-50"
                  : "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
              }`}
            >
              {access.mfaEnrolled ? "Security / MFA" : "Enroll MFA"}
            </a>
            <PendingActionsButton totalCount={summary.pendingActionsCount} items={summary.pendingActions} />
          </div>
        </header>
        {!access.mfaEnrolled && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-950">
            MFA is not yet enrolled on your account.{" "}
            <a href="/mfa/setup" className="underline">
              Set up Passkey or TOTP Authenticator now
            </a>{" "}
            before mandatory MFA enforcement begins.
          </div>
        )}
        {children}
      </main>
    </div>
  );
}