"use client";

import { FormEvent, useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { isWebAuthnSupported, runPasskeyRegistration } from "@/lib/webauthn-client";

export default function MfaSetupPage() {
  const router = useRouter();
  const { update } = useSession();

  const [webAuthnAvailable, setWebAuthnAvailable] = useState(false);
  const [passkeyLabel, setPasskeyLabel] = useState("Work Laptop / YubiKey");
  const [passkeyLoading, setPasskeyLoading] = useState(false);

  const [manualSecret, setManualSecret] = useState("");
  const [otpauthUri, setOtpauthUri] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [totpLoading, setTotpLoading] = useState(false);

  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [statusMessage, setStatusMessage] = useState("");

  useEffect(() => {
    setWebAuthnAvailable(isWebAuthnSupported());
  }, []);

  async function finalizeSession(payload: {
    mfaVerifiedAt?: number | null;
    stepUpVerifiedAt?: number | null;
    recoveryCodes?: string[];
  }) {
    await update({
      mfaVerifiedAt: payload.mfaVerifiedAt ?? Date.now(),
      stepUpVerifiedAt: payload.stepUpVerifiedAt ?? Date.now(),
      mfaPending: false,
      mfaEnrolled: true,
      rotateSessionReason: "MFA_ENROLLED",
    } as any);

    if (payload.recoveryCodes && payload.recoveryCodes.length > 0) {
      setRecoveryCodes(payload.recoveryCodes);
      return;
    }
    router.push("/");
    router.refresh();
  }

  async function handlePasskeyRegister() {
    setError("");
    setStatusMessage("");
    setPasskeyLoading(true);
    try {
      const optRes = await fetch("/api/admin/mfa/webauthn/register/options", { method: "POST" });
      const optData = await optRes.json().catch(() => null);
      if (!optRes.ok || !optData?.options) {
        throw new Error(optData?.message || "Failed to initialize passkey registration");
      }

      const credential = await runPasskeyRegistration(optData.options);
      const verifyRes = await fetch("/api/admin/mfa/webauthn/register/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ credential, label: passkeyLabel }),
      });
      const verifyData = await verifyRes.json().catch(() => null);
      if (!verifyRes.ok) {
        throw new Error(verifyData?.message || "Passkey verification failed");
      }

      setStatusMessage("Passkey enrolled successfully.");
      await finalizeSession(verifyData);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to enroll passkey");
    } finally {
      setPasskeyLoading(false);
    }
  }

  async function handleStartTotp() {
    setError("");
    setStatusMessage("");
    setTotpLoading(true);
    try {
      const res = await fetch("/api/admin/mfa/totp/setup", { method: "POST" });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.manualSecret) {
        throw new Error(data?.message || "Failed to start TOTP setup");
      }
      setManualSecret(data.manualSecret);
      setOtpauthUri(data.otpauthUri || "");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to generate TOTP secret");
    } finally {
      setTotpLoading(false);
    }
  }

  async function handleVerifyTotp(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    setStatusMessage("");
    setTotpLoading(true);
    try {
      const res = await fetch("/api/admin/mfa/totp/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: totpCode, mode: "enroll" }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.message || "Invalid TOTP verification code");
      }
      setStatusMessage("Authenticator app (TOTP) enrolled successfully.");
      await finalizeSession(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to verify TOTP");
    } finally {
      setTotpLoading(false);
    }
  }

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-2xl items-center px-4 py-8">
      <div className="panel w-full space-y-6 p-6">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">
            Admin Security
          </p>
          <h1 className="mt-1 text-2xl font-extrabold text-slate-950">Enroll Multi-Factor Authentication</h1>
          <p className="mt-1 text-sm text-slate-600">
            Register a Passkey / YubiKey (recommended) or configure an Authenticator App (TOTP). WhatsApp and SMS OTPs are disabled for admin security.
          </p>
        </div>

        {recoveryCodes ? (
          <div className="space-y-4 rounded-xl border border-amber-300 bg-amber-50 p-5">
            <h2 className="text-base font-bold text-amber-950">Save Your Recovery Codes Now</h2>
            <p className="text-sm text-amber-900">
              These single-use codes are shown only once. Store them in your password manager in case you lose your hardware key or phone.
            </p>
            <div className="grid grid-cols-2 gap-2 rounded-lg border border-amber-200 bg-white p-3 font-mono text-sm">
              {recoveryCodes.map((code) => (
                <div key={code}>{code}</div>
              ))}
            </div>
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => void navigator.clipboard?.writeText(recoveryCodes.join("\n"))}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-800"
              >
                Copy Codes
              </button>
              <button
                type="button"
                onClick={() => {
                  router.push("/");
                  router.refresh();
                }}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-bold text-white"
              >
                Continue to Admin Portal
              </button>
            </div>
          </div>
        ) : (
          <div className="grid gap-5 md:grid-cols-2">
            <section className="rounded-xl border border-slate-200 p-4 space-y-3">
              <h2 className="text-sm font-bold text-slate-900">Option 1: Passkey / Security Key</h2>
              <p className="text-xs text-slate-600">
                Phishing-resistant WebAuthn passkey (YubiKey, Touch ID, Windows Hello).
              </p>
              <input
                type="text"
                value={passkeyLabel}
                onChange={(e) => setPasskeyLabel(e.target.value)}
                placeholder="Key Label"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <button
                type="button"
                disabled={!webAuthnAvailable || passkeyLoading}
                onClick={() => void handlePasskeyRegister()}
                className="w-full rounded-lg bg-slate-900 px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
              >
                {passkeyLoading ? "Waiting for Security Key..." : "Enroll Passkey / Security Key"}
              </button>
              {!webAuthnAvailable && (
                <p className="text-xs text-amber-700">WebAuthn is not available in this browser context.</p>
              )}
            </section>

            <section className="rounded-xl border border-slate-200 p-4 space-y-3">
              <h2 className="text-sm font-bold text-slate-900">Option 2: Authenticator App (TOTP)</h2>
              <p className="text-xs text-slate-600">
                Use Google Authenticator, 1Password, or Authy with the manual key below.
              </p>
              {!manualSecret ? (
                <button
                  type="button"
                  disabled={totpLoading}
                  onClick={() => void handleStartTotp()}
                  className="w-full rounded-lg border border-slate-900 px-4 py-2 text-xs font-bold text-slate-900 disabled:opacity-50"
                >
                  {totpLoading ? "Generating..." : "Generate Authenticator Secret"}
                </button>
              ) : (
                <form className="space-y-3" onSubmit={handleVerifyTotp}>
                  <div className="rounded-lg bg-slate-50 p-2.5 text-xs">
                    <p className="font-semibold text-slate-700">Manual Setup Key:</p>
                    <p className="mt-1 break-all font-mono text-slate-950 select-all">{manualSecret}</p>
                    {otpauthUri && (
                      <p className="mt-1 truncate text-[11px] text-slate-500" title={otpauthUri}>
                        {otpauthUri}
                      </p>
                    )}
                  </div>
                  <input
                    type="text"
                    inputMode="numeric"
                    required
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value)}
                    placeholder="6-digit code"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <button
                    type="submit"
                    disabled={totpLoading}
                    className="w-full rounded-lg bg-slate-900 px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
                  >
                    {totpLoading ? "Verifying..." : "Verify & Enable TOTP"}
                  </button>
                </form>
              )}
            </section>
          </div>
        )}

        {statusMessage && <p className="text-sm font-semibold text-emerald-700">{statusMessage}</p>}
        {error && <p className="text-sm font-semibold text-red-600">{error}</p>}
      </div>
    </div>
  );
}

