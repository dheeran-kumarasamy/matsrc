"use client";

import { FormEvent, Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

function InviteAcceptForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const token = searchParams.get("token") || "";

  const [loadingInvite, setLoadingInvite] = useState(true);
  const [inviteInfo, setInviteInfo] = useState<{ email: string; name: string; expiresAt: string } | null>(null);
  const [inviteError, setInviteError] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [accepted, setAccepted] = useState(false);

  useEffect(() => {
    let active = true;
    async function loadInvite() {
      if (!token) {
        setInviteError("Invite token is missing.");
        setLoadingInvite(false);
        return;
      }
      const res = await fetch(`/api/admin/invites/accept?token=${encodeURIComponent(token)}`, {
        cache: "no-store",
      });
      const data = await res.json().catch(() => null);
      if (!active) return;
      if (!res.ok || !data?.invite) {
        setInviteError(data?.message || "Invite link is invalid or expired.");
      } else {
        setInviteInfo(data.invite);
      }
      setLoadingInvite(false);
    }
    void loadInvite();
    return () => {
      active = false;
    };
  }, [token]);

  async function handleAccept(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSubmitError("");
    if (password.length < 14) {
      setSubmitError("Password must be at least 14 characters.");
      return;
    }
    if (password !== confirmPassword) {
      setSubmitError("Passwords do not match.");
      return;
    }

    setSubmitting(true);
    const res = await fetch("/api/admin/invites/accept", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, password }),
    });
    const data = await res.json().catch(() => null);
    setSubmitting(false);

    if (!res.ok) {
      setSubmitError(data?.message || "Failed to accept invite.");
      return;
    }

    setAccepted(true);
    setTimeout(() => {
      router.push("/sign-in");
    }, 1500);
  }

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-md items-center px-4">
      <div className="panel w-full p-6">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">Buildohub.in</p>
        <h1 className="mt-2 text-2xl font-extrabold text-slate-950">Accept Admin Invitation</h1>

        {loadingInvite ? (
          <p className="mt-4 text-sm text-slate-600">Validating invitation link...</p>
        ) : inviteError ? (
          <p className="mt-4 rounded-lg bg-red-50 p-3 text-sm font-semibold text-red-700">{inviteError}</p>
        ) : accepted ? (
          <div className="mt-4 rounded-lg bg-emerald-50 p-4 text-sm font-semibold text-emerald-800">
            Account activated! Redirecting to Sign In (you will enroll MFA next)...
          </div>
        ) : (
          <form className="mt-4 space-y-4" onSubmit={handleAccept}>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
              <p className="font-semibold text-slate-900">{inviteInfo?.name}</p>
              <p className="text-slate-600">{inviteInfo?.email}</p>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">
                Set Password (min 14 characters, unique passphrase)
              </label>
              <input
                type="password"
                required
                minLength={14}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                placeholder="At least 14 characters"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">Confirm Password</label>
              <input
                type="password"
                required
                minLength={14}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>

            {submitError && <p className="text-sm font-semibold text-red-600">{submitError}</p>}

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50"
            >
              {submitting ? "Activating..." : "Activate Admin Account"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

export default function AcceptInvitePage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-sm text-slate-600">Loading...</div>}>
      <InviteAcceptForm />
    </Suspense>
  );
}

