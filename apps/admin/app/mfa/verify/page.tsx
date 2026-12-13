"use client";

import { FormEvent, Suspense, useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import { isWebAuthnSupported, runPasskeyAuthentication } from "@/lib/webauthn-client";

function MfaVerifyInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const callbackUrl = searchParams.get("callbackUrl") || "/";
  const { update } = useSession();

  const [mode, setMode] = useState<"totp" | "recovery">("totp");
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [hasPasskeys, setHasPasskeys] = useState(false);
  const [hasTotp, setHasTotp] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    fetch("/api/admin/mfa/status", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        setHasPasskeys(Array.isArray(data.passkeys) && data.passkeys.length > 0 && isWebAuthnSupported());
        setHasTotp(Boolean(data.totpEnabled));
        if (!data.mfaEnrolled) {
          router.replace("/mfa/setup");
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [router]);

  async function completeVerification(mfaVerifiedAt: number | null, stepUpVerifiedAt: number | null) {
    await update({
      mfaVerifiedAt: mfaVerifiedAt ?? Date.now(),
      stepUpVerifiedAt: stepUpVerifiedAt ?? Date.now(),
      mfaPending: false,
      mfaEnrolled: true,
      rotateSessionReason: "MFA_VERIFIED",
    } as any);
    router.push(callbackUrl.startsWith("/") ? callbackUrl : "/");
    router.refresh();
  }

  async function handlePasskeyVerify() {
    setError("");
    setLoading(true);
    try {
      const optRes = await fetch("/api/admin/mfa/webauthn/authenticate/options", { method: "POST" });
      const optData = await optRes.json().catch(() => null);
      if (!optRes.ok || !optData?.options) {
        throw new Error(optData?.message || "Unable to load passkey challenge");
      }
      const credential = await runPasskeyAuthentication(optData.options);
      const verRes = await fetch("/api/admin/mfa/webauthn/authenticate/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ credential }),
      });
      const verData = await verRes.json().catch(() => null);
      if (!verRes.ok) {
        throw new Error(verData?.message || "Passkey verification failed");
      }
      await completeVerification(verData.mfaVerifiedAt, verData.stepUpVerifiedAt);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Passkey verification failed");
    } finally {
      setLoading(false);
    }
  }

  async function handleCodeSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const endpoint = mode === "totp" ? "/api/admin/mfa/totp/verify" : "/api/admin/mfa/recovery/verify";
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(mode === "totp" ? { code, mode: "verify" } : { code }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.message || "Verification failed");
      }
      await completeVerification(data.mfaVerifiedAt, data.stepUpVerifiedAt);
    } catch (err) {
      setError(err instanceof Error ? err.message : "MFA verification failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-md items-center px-4">
      <div className="panel w-full space-y-5 p-6">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">Admin Verification</p>
          <h1 className="mt-1 text-2xl font-extrabold text-slate-950">Verify Second Factor</h1>
          <p className="mt-1 text-sm text-slate-600">
            Complete MFA verification to access the Admin Portal.
          </p>
        </div>

        {hasPasskeys && (
          <button
            type="button"
            disabled={loading}
            onClick={() => void handlePasskeyVerify()}
            className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50"
          >
            {loading ? "Verifying..." : "Verify with Passkey / Security Key"}
          </button>
        )}

        {(hasTotp || mode === "recovery") && (
          <form className="space-y-3" onSubmit={handleCodeSubmit}>
            <label className="block text-xs font-semibold text-slate-600">
              {mode === "totp" ? "6-Digit Authenticator Code" : "Recovery Code"}
            </label>
            <input
              type="text"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder={mode === "totp" ? "123456" : "XXXX-XXXX-XXXX"}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-lg border border-slate-900 bg-white px-4 py-2 text-sm font-bold text-slate-900 hover:bg-slate-50 disabled:opacity-50"
            >
              {loading ? "Verifying..." : mode === "totp" ? "Verify Code" : "Use Recovery Code"}
            </button>
          </form>
        )}

        <div className="flex justify-between text-xs text-slate-500">
          <button
            type="button"
            onClick={() => {
              setMode(mode === "totp" ? "recovery" : "totp");
              setCode("");
              setError("");
            }}
            className="underline hover:text-slate-900"
          >
            {mode === "totp" ? "Use a recovery code instead" : "Use authenticator code"}
          </button>
          <a href="/mfa/setup" className="underline hover:text-slate-900">
            Manage MFA factors
          </a>
        </div>

        {error && <p className="text-sm font-semibold text-red-600">{error}</p>}
      </div>
    </div>
  );
}

export default function MfaVerifyPage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-sm text-slate-600">Loading...</div>}>
      <MfaVerifyInner />
    </Suspense>
  );
}

