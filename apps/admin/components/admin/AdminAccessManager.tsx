"use client";

import { FormEvent, useState } from "react";
import {
  ADMIN_FUNCTIONAL_ROLES,
  menuLabel,
  roleLabel,
  type AdminFunctionalRole,
  type AdminMenu,
} from "@/lib/rbac-shared";
import { StepUpModal } from "@/components/admin/StepUpModal";

type AdminUser = {
  id: string;
  name: string | null;
  email: string | null;
  role: "ADMIN" | "SUPER_ADMIN";
  mfaEnrolled?: boolean;
  menus: AdminMenu[];
  adminRoles?: AdminFunctionalRole[];
};

type PendingInvite = {
  id: string;
  name: string;
  email: string;
  expiresAt: string;
};

export function AdminAccessManager({
  users,
  pendingInvites = [],
  allMenus,
}: {
  users: AdminUser[];
  pendingInvites?: PendingInvite[];
  allMenus: AdminMenu[];
}) {
  const [local, setLocal] = useState<AdminUser[]>(users);
  const [invites, setInvites] = useState<PendingInvite[]>(pendingInvites);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [resettingId, setResettingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string>("");

  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");
  const [issuedInviteUrl, setIssuedInviteUrl] = useState("");

  const [stepUpOpen, setStepUpOpen] = useState(false);
  const [pendingRetry, setPendingRetry] = useState<(() => Promise<void>) | null>(null);

  function promptStepUpAndRetry(fn: () => Promise<void>) {
    setPendingRetry(() => fn);
    setStepUpOpen(true);
  }

  async function sendInviteRequest() {
    setCreating(true);
    setCreateError("");
    setIssuedInviteUrl("");

    const response = await fetch("/api/admin/invites", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: newName, email: newEmail }),
    });

    const data = (await response.json().catch(() => null)) as {
      ok?: boolean;
      code?: string;
      message?: string;
      invite?: PendingInvite;
      inviteUrl?: string;
    } | null;

    setCreating(false);

    if (response.status === 403 && data?.code === "STEP_UP_REQUIRED") {
      promptStepUpAndRetry(sendInviteRequest);
      return;
    }

    if (!response.ok || !data?.invite || !data.inviteUrl) {
      setCreateError(data?.message || "Failed to send admin invite");
      return;
    }

    setInvites((prev) => [data.invite!, ...prev.filter((i) => i.email !== data.invite!.email)]);
    setNewName("");
    setNewEmail("");
    setIssuedInviteUrl(data.inviteUrl);
  }

  async function handleInviteSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    await sendInviteRequest();
  }

  async function revokeInvite(inviteId: string) {
    const response = await fetch(`/api/admin/invites/${inviteId}`, { method: "DELETE" });
    const data = (await response.json().catch(() => null)) as { code?: string; message?: string } | null;
    if (response.status === 403 && data?.code === "STEP_UP_REQUIRED") {
      promptStepUpAndRetry(() => revokeInvite(inviteId));
      return;
    }
    if (!response.ok) {
      setFeedback(data?.message || "Failed to revoke invite");
      return;
    }
    setInvites((prev) => prev.filter((inv) => inv.id !== inviteId));
    setFeedback("Invite revoked.");
  }

  function toggleMenu(userId: string, menu: AdminMenu) {
    setLocal((prev) =>
      prev.map((user) => {
        if (user.id !== userId || user.role === "SUPER_ADMIN") return user;
        const has = user.menus.includes(menu);
        return {
          ...user,
          menus: has ? user.menus.filter((m) => m !== menu) : [...user.menus, menu],
        };
      })
    );
  }

  function toggleRole(userId: string, functionalRole: AdminFunctionalRole) {
    setLocal((prev) =>
      prev.map((user) => {
        if (user.id !== userId) return user;
        const current = user.adminRoles ?? [];
        const has = current.includes(functionalRole);
        return {
          ...user,
          adminRoles: has ? current.filter((r) => r !== functionalRole) : [...current, functionalRole],
        };
      })
    );
  }

  async function save(userId: string) {
    const user = local.find((u) => u.id === userId);
    if (!user) return;

    setSavingId(userId);
    setFeedback("");

    const response = await fetch(`/api/admin/access/${userId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ menus: user.menus, adminRoles: user.adminRoles ?? [] }),
    });

    const data = (await response.json().catch(() => null)) as { code?: string; message?: string } | null;
    setSavingId(null);

    if (response.status === 403 && data?.code === "STEP_UP_REQUIRED") {
      promptStepUpAndRetry(() => save(userId));
      return;
    }

    if (!response.ok) {
      setFeedback(data?.message || "Failed to save access changes");
      return;
    }

    setFeedback("Access updated successfully (existing sessions rotated/revoked).");
  }

  async function resetMfa(userId: string) {
    setResettingId(userId);
    setFeedback("");

    const response = await fetch(`/api/admin/mfa/reset/${userId}`, { method: "POST" });
    const data = (await response.json().catch(() => null)) as { code?: string; message?: string } | null;
    setResettingId(null);

    if (response.status === 403 && data?.code === "STEP_UP_REQUIRED") {
      promptStepUpAndRetry(() => resetMfa(userId));
      return;
    }

    if (!response.ok) {
      setFeedback(data?.message || "Failed to reset MFA");
      return;
    }

    setLocal((prev) => prev.map((u) => (u.id === userId ? { ...u, mfaEnrolled: false } : u)));
    setFeedback("MFA reset and active sessions revoked for user.");
  }

  return (
    <section className="panel p-5">
      <StepUpModal
        open={stepUpOpen}
        onClose={() => {
          setStepUpOpen(false);
          setPendingRetry(null);
        }}
        onSuccess={() => {
          setStepUpOpen(false);
          const fn = pendingRetry;
          setPendingRetry(null);
          if (fn) void fn();
        }}
      />

      <h3 className="text-xl font-extrabold text-slate-950">Admin Access Control</h3>
      <p className="mt-1 text-sm text-slate-600">
        Super Admin invites new Admin users via single-use 24-hour onboarding links and manages multi-role assignments, menu permissions & MFA.
      </p>

      <form onSubmit={handleInviteSubmit} className="mt-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
        <h4 className="text-sm font-bold text-slate-900">Invite Admin User (Expiring Onboarding Link)</h4>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <input
            type="text"
            required
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Full Name"
            aria-label="Invited admin full name"
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
          <input
            type="email"
            required
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
            placeholder="admin@buildohub.in"
            aria-label="Invited admin email"
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
        </div>
        {createError && <p className="mt-2 text-xs font-semibold text-red-600">{createError}</p>}
        {issuedInviteUrl && (
          <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs">
            <p className="font-bold text-emerald-900">
              One-Time Invite Link Created (expires in 24 hours):
            </p>
            <div className="mt-1 flex items-center gap-2">
              <code className="flex-1 break-all rounded bg-white px-2 py-1 text-[11px] text-slate-800 select-all">
                {issuedInviteUrl}
              </code>
              <button
                type="button"
                onClick={() => void navigator.clipboard?.writeText(issuedInviteUrl)}
                className="rounded border border-emerald-400 bg-white px-2.5 py-1 font-bold text-emerald-900"
              >
                Copy
              </button>
            </div>
          </div>
        )}
        <div className="mt-3 flex justify-end">
          <button
            type="submit"
            disabled={creating}
            className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
          >
            {creating ? "Generating Invite..." : "Generate Admin Invite"}
          </button>
        </div>
      </form>

      {invites.length > 0 && (
        <div className="mt-4 rounded-xl border border-slate-200 p-4">
          <h4 className="text-sm font-bold text-slate-900">Pending Invites</h4>
          <div className="mt-2 space-y-2">
            {invites.map((inv) => (
              <div key={inv.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  <span className="font-semibold text-slate-900">{inv.name}</span>{" "}
                  <span className="text-slate-500">({inv.email})</span>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-slate-500">
                    Expires {new Date(inv.expiresAt).toLocaleString("en-IN")}
                  </span>
                  <button
                    type="button"
                    onClick={() => void revokeInvite(inv.id)}
                    className="rounded border border-red-300 px-2 py-1 font-bold text-red-700 hover:bg-red-50"
                  >
                    Revoke
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {feedback && <p className="mt-3 text-sm font-semibold text-blue-700">{feedback}</p>}

      <div className="mt-4 space-y-4">
        {local.map((user) => (
          <article key={user.id} className="rounded-xl border border-slate-200 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-bold text-slate-900">{user.name || user.email || "Unnamed"}</p>
                <p className="text-xs text-slate-500">{user.email || "No email"}</p>
              </div>
              <div className="flex items-center gap-2">
                <span
                  className={`rounded-full px-2.5 py-1 text-xs font-bold ${
                    user.mfaEnrolled ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"
                  }`}
                >
                  {user.mfaEnrolled ? "MFA Enrolled" : "MFA Pending"}
                </span>
                <span className="rounded-full bg-slate-900 px-2 py-1 text-xs font-bold text-white">
                  {user.role === "SUPER_ADMIN" ? "SUPER ADMIN" : "ADMIN"}
                </span>
              </div>
            </div>

            <div className="mt-4">
              <p className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-500">
                Functional Roles (Multi-Role)
              </p>
              <div className="flex flex-wrap gap-2">
                {ADMIN_FUNCTIONAL_ROLES.map((fRole) => {
                  const assigned = (user.adminRoles ?? []).includes(fRole);
                  return (
                    <label
                      key={`${user.id}:role:${fRole}`}
                      className="flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold"
                    >
                      <input
                        type="checkbox"
                        checked={assigned || (user.role === "SUPER_ADMIN" && fRole === "SUPER_ADMIN")}
                        disabled={user.role === "SUPER_ADMIN" && fRole === "SUPER_ADMIN"}
                        onChange={() => toggleRole(user.id, fRole)}
                      />
                      <span>{roleLabel(fRole)}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {allMenus.map((menu) => {
                const checked = user.role === "SUPER_ADMIN" || user.menus.includes(menu);
                return (
                  <label key={`${user.id}:${menu}`} className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={user.role === "SUPER_ADMIN"}
                      onChange={() => toggleMenu(user.id, menu)}
                    />
                    <span>{menuLabel(menu)}</span>
                  </label>
                );
              })}
            </div>

            <div className="mt-4 flex flex-wrap justify-end gap-2">
              {user.mfaEnrolled && (
                <button
                  type="button"
                  onClick={() => void resetMfa(user.id)}
                  disabled={resettingId === user.id}
                  className="rounded-lg border border-red-300 px-3 py-2 text-xs font-bold text-red-700 hover:bg-red-50 disabled:opacity-50"
                >
                  {resettingId === user.id ? "Resetting MFA..." : "Reset MFA"}
                </button>
              )}
              <button
                type="button"
                onClick={() => void save(user.id)}
                disabled={savingId === user.id}
                className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
              >
                {savingId === user.id ? "Saving..." : "Save Permissions"}
              </button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
