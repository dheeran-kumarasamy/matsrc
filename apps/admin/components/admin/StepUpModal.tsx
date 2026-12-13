"use client";

import { FormEvent, useState } from "react";
import { useSession } from "next-auth/react";
import { isWebAuthnSupported, runPasskeyAuthentication } from "@/lib/webauthn-client";

export function StepUpModal({
  open,
  onClose,
  onSuccess,
  title = "Verify Identity to Continue",
}: {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
  title?: string;
}) {
  const { update } = useSession();
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  if (!open) return null;

  async function finalizeStepUp(data: { mfaVerifiedAt?: number | null; stepUpVerifiedAt?: number | null }) {
    await update({
      mfaVerifiedAt: data.mfaVerifiedAt ?? Date.now(),
      stepUpVerifiedAt: data.stepUpVerifiedAt ?? Date.now(),
      mfaPending: false,
      rotateSessionReason: "STEP_UP_VERIFIED",
    } as any);
    setCode("");
    onSuccess();
  }

  async function handleTotpSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = await fetch("/api/admin/auth/step-up", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ method: "totp", code }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.message || "Step-up verification failed");
      }
      await finalizeStepUp(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Step-up verification failed");
    } finally {
      setLoading(false);
    }
  }

  async function handlePasskeyStepUp() {
    setError("");
    setLoading(true);
    try {
      const optRes = await fetch("/api/admin/mfa/webauthn/authenticate/options", { method: "POST" });
      const optData = await optRes.json().catch(() => null);
      if (!optRes.ok || !optData?.options) {
        throw new Error(optData?.message || "No passkeys enrolled on your account");
      }
      const credential = await runPasskeyAuthentication(optData.options);
      const res = await fetch("/api/admin/auth/step-up", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ method: "webauthn", credential }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.message || "Passkey step-up failed");
      }
      await finalizeStepUp(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Passkey step-up failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
      <div className="panel w-full max-w-md space-y-4 bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.15em] text-slate-500">5-Minute Step-Up</p>
            <h3 className="text-lg font-extrabold text-slate-950">{title}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded px-2 py-1 text-xs font-bold text-slate-500 hover:bg-slate-100"
          >
            Close
          </button>
        </div>

        <p className="text-xs text-slate-600">
          This sensitive operation requires a fresh MFA check within the last 5 minutes.
        </p>

        {isWebAuthnSupported() && (
          <button
            type="button"
            disabled={loading}
            onClick={() => void handlePasskeyStepUp()}
            className="w-full rounded-lg bg-slate-900 px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
          >
            Verify with Passkey / Security Key
          </button>
        )}

        <form className="space-y-3" onSubmit={handleTotpSubmit}>
          <input
            type="text"
            inputMode="numeric"
            required
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="6-digit Authenticator Code"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-lg border border-slate-900 px-4 py-2 text-xs font-bold text-slate-900 disabled:opacity-50"
          >
            {loading ? "Verifying..." : "Confirm Authenticator Code"}
          </button>
        </form>

        {error && <p className="text-xs font-semibold text-red-600">{error}</p>}
      </div>
    </div>
  );
}

