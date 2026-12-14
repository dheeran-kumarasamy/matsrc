"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { TurnstileWidget } from "@matsrc/ui";
import { signIn } from "@/lib/auth-client";
import GoogleIcon from "@/components/shared/GoogleIcon";

// UF-01 Steps 1–5
//
// C22 fix: removed the "Select Role" step entirely. This is the customer
// (Builder) portal's registration page — apps/web has no supplier-facing
// registration flow (supplier sign-up/onboarding is a completely separate
// app, apps/supplier, with its own auth.ts/onboarding page), so asking the
// customer to choose between "Builder"/"Supplier" here was unnecessary and
// confusing. The role is now a fixed constant (never a user-selectable or
// otherwise client-controlled value) matching the SAME default this portal
// already assigns a brand-new user elsewhere when no explicit choice is
// made — see /api/auth/verify-otp/route.ts's `create: { ..., role:
// "BUILDER" }` and lib/builder-db.ts's getOrCreateBuilder (`role:
// "BUILDER"`). The backend (/api/auth/set-role) still independently
// validates the role value server-side (rejects anything other than
// "BUILDER"/"SUPPLIER") — this change does not weaken that validation, it
// just stops presenting a choice that doesn't apply to this portal.
const CUSTOMER_PORTAL_ROLE = "BUILDER" as const;

export default function RegisterPage() {
  const router = useRouter();
  const [step, setStep] = useState<"channel" | "otp" | "contact">("channel");
  const [channel, setChannel] = useState<"phone" | "email">("phone");
  const [identifier, setIdentifier] = useState("");
  const [name, setName] = useState("");
  const [otp, setOtp] = useState("");
  const [whatsappNumber, setWhatsappNumber] = useState("");
  const [whatsappConsent, setWhatsappConsent] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileReset, setTurnstileReset] = useState(0);
  const handleTurnstileToken = useCallback((token: string) => setTurnstileToken(token), []);

  async function handleSendOtp(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = await fetch("/api/auth/send-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channel,
          identifier,
          name,
          intent: "signup",
          turnstileToken: turnstileToken || undefined,
        }),
      });
      if (!res.ok) {
        setTurnstileReset((v) => v + 1);
        throw new Error((await res.json()).message);
      }
      setTurnstileReset((v) => v + 1);
      setStep("otp");
    } catch (err: any) {
      setTurnstileReset((v) => v + 1);
      setError(err.message ?? "Failed to send OTP");
    } finally {
      setLoading(false);
    }
  }

  async function handleVerifyOtp(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = await fetch("/api/auth/verify-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channel,
          identifier,
          otp,
          name,
          turnstileToken: turnstileToken || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setTurnstileReset((v) => v + 1);
        throw new Error(data.message);
      }

      if (!data.loginToken) {
        throw new Error("Verification succeeded without a login token. Please try again.");
      }

      const signInResult = await signIn("credentials", {
        loginToken: data.loginToken,
        redirect: false,
      });
      if (!signInResult || signInResult.error) {
        throw new Error("Signed in but could not start your session. Please try again.");
      }

      // C22 fix: go straight to the Contact step — Select Role removed.
      setStep("contact");
    } catch (err: any) {
      setError(err.message ?? "Invalid OTP");
    } finally {
      setLoading(false);
    }
  }

  async function handleContactSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    try {
      const res = await fetch("/api/auth/set-role", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          // C22 fix: always the fixed customer-portal role — never a
          // user-selected value. /api/auth/set-role still independently
          // validates this server-side.
          role: CUSTOMER_PORTAL_ROLE,
          whatsappNumber: whatsappNumber.trim() || null,
          whatsappConsent,
        }),
      });
      if (!res.ok) throw new Error((await res.json()).message);
      // Redirect to KYC upload step
      router.push("/auth/kyc");
    } catch (err: any) {
      setError(err.message ?? "Failed to save contact info");
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <h2 className="posh-heading text-2xl mb-2" style={{ color: "var(--posh-fg)" }}>Create your account</h2>

      {/* Step indicator */}
      <div className="flex items-center gap-2 mb-6 overflow-x-auto">
        {["Details", "Verify OTP", "Select Role", "Contact"].map((label, i) => {
          const stepIndex = ["channel", "otp", "role", "contact"].indexOf(step);
          const done = i <= stepIndex;
          return (
            <div key={label} className="flex items-center gap-2 flex-shrink-0">
              <div
                className="w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold"
                style={done ? { background: "var(--posh-primary)", color: "var(--posh-primary-fg)" } : { background: "var(--posh-border)", color: "var(--posh-fg-muted)" }}
              >
                {i + 1}
              </div>
              <span className="text-xs whitespace-nowrap font-medium" style={{ color: done ? "var(--posh-primary)" : "var(--posh-fg-muted)" }}>{label}</span>
              {i < 3 && <div className="h-px w-4 flex-shrink-0" style={{ background: i < stepIndex ? "var(--posh-primary)" : "var(--posh-border)" }} />}
            </div>
          );
        })}
      </div>

      {step === "channel" && (
        <form onSubmit={handleSendOtp} className="space-y-4">
          {/* Social login — C02 fix: this previously used a bare <a href>
              pointing straight at Auth.js's GET /api/auth/signin/google
              endpoint. Auth.js (NextAuth v5) requires a valid CSRF token on
              sign-in requests, normally attached automatically by the
              signIn() client helper used below; a plain anchor navigation
              never attaches it, so Auth.js rejected the request and bounced
              the user to the configured error/sign-in page
              (authConfig.pages.signIn = "/auth/login" in apps/web/auth.ts)
              instead of ever reaching Google. Using the same signIn("google")
              client call already used successfully on the Sign In page
              (auth/login/page.tsx) and the supplier portal's Google button
              fixes this without introducing a second auth mechanism — a new
              Google user is still lazily created as a BUILDER the first time
              an authenticated API route resolves their session
              (lib/builder-db.ts's getOrCreateBuilder/resolveUserCtx), exactly
              like the existing phone/email OTP flow; an existing
              Google-linked account (allowDangerousEmailAccountLinking: true
              in auth.ts) is simply signed back into its same User row. */}
          <button
            type="button"
            onClick={() => signIn("google", { callbackUrl: "/newdashboard" })}
            className="w-full flex items-center justify-center gap-3 rounded-lg border py-2.5 text-sm font-medium transition-colors hover:opacity-80"
            style={{ borderColor: "var(--posh-border)", color: "var(--posh-fg)" }}
          >
            {/* C23 fix: button previously had no logo at all — just text.
                Shared GoogleIcon component (components/shared/GoogleIcon.tsx,
                extracted from the Sign In page's existing working Google
                button) so both pages render identical, correctly sized/
                aligned Google branding. */}
            <GoogleIcon />
            <span>Continue with Google</span>
          </button>
          <div className="relative">
            <div className="absolute inset-0 flex items-center"><div className="w-full border-t" style={{ borderColor: "var(--posh-border)" }} /></div>
            <div className="relative flex justify-center text-xs px-2" style={{ color: "var(--posh-fg-muted)", background: "var(--posh-bg-card)" }}>or</div>
          </div>

          <input
            type="text"
            placeholder="Full name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            className="w-full rounded-lg border px-4 py-2.5 text-base focus:outline-none focus:ring-2"
            style={{ borderColor: "var(--posh-border)", background: "transparent", color: "var(--posh-fg)" }}
          />

          <div className="flex rounded-lg border overflow-hidden" style={{ borderColor: "var(--posh-border)" }}>
            <button type="button" onClick={() => setChannel("phone")} className="flex-1 py-2 text-sm font-medium transition-colors"
              style={channel === "phone" ? { background: "var(--posh-primary)", color: "var(--posh-primary-fg)" } : { color: "var(--posh-fg-muted)" }}>Phone</button>
            <button type="button" onClick={() => setChannel("email")} className="flex-1 py-2 text-sm font-medium transition-colors"
              style={channel === "email" ? { background: "var(--posh-primary)", color: "var(--posh-primary-fg)" } : { color: "var(--posh-fg-muted)" }}>Email</button>
          </div>

          <input
            type={channel === "phone" ? "tel" : "email"}
            placeholder={channel === "phone" ? "+91 98765 43210" : "you@example.com"}
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            required
            className="w-full rounded-lg border px-4 py-2.5 text-base focus:outline-none focus:ring-2"
            style={{ borderColor: "var(--posh-border)", background: "transparent", color: "var(--posh-fg)" }}
          />
          <TurnstileWidget action="send_otp" onToken={handleTurnstileToken} resetSignal={turnstileReset} />
          {error && <p className="text-red-400 text-xs">{error}</p>}
          <button type="submit" disabled={loading} className="posh-btn-solid w-full min-h-[44px] rounded-lg py-2.5 text-sm font-medium disabled:opacity-50">
            {loading ? "Sending..." : "Send OTP"}
          </button>
        </form>
      )}

      {step === "otp" && (
        <form onSubmit={handleVerifyOtp} className="space-y-4">
          <p className="text-sm" style={{ color: "var(--posh-fg-muted)" }}>Enter the 6-digit OTP sent to <strong style={{ color: "var(--posh-fg)" }}>{identifier}</strong></p>
          <input
            type="text"
            inputMode="numeric"
            maxLength={6}
            placeholder="• • • • • •"
            value={otp}
            onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))}
            required
            className="w-full rounded-lg border px-4 py-2.5 text-base text-center tracking-widest focus:outline-none focus:ring-2"
            style={{ borderColor: "var(--posh-border)", background: "transparent", color: "var(--posh-fg)" }}
          />
          <TurnstileWidget action="verify_otp" onToken={handleTurnstileToken} resetSignal={turnstileReset} />
          {error && <p className="text-red-400 text-xs">{error}</p>}
          <button type="submit" disabled={loading || otp.length < 6} className="posh-btn-solid w-full rounded-lg py-2.5 text-sm font-medium disabled:opacity-50">
            {loading ? "Verifying..." : "Verify OTP"}
          </button>
        </form>
      )}

      {/* C22 fix: "Select Role" step removed entirely — this customer
          portal only ever registers a Builder account (see
          CUSTOMER_PORTAL_ROLE above); the OTP step now transitions directly
          into "contact". */}

      {step === "contact" && (
        <form onSubmit={handleContactSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium mb-1" style={{ color: "var(--posh-fg-muted)" }}>WhatsApp Number (Optional)</label>
            <p className="text-xs mb-2" style={{ color: "var(--posh-fg-muted)" }}>For order updates & support. We'll use your phone number if you skip this.</p>
            <input
              type="tel"
              placeholder="+91 98765 43210"
              value={whatsappNumber}
              onChange={(e) => setWhatsappNumber(e.target.value)}
              className="w-full rounded-lg border px-4 py-2.5 text-base focus:outline-none focus:ring-2"
              style={{ borderColor: "var(--posh-border)", background: "transparent", color: "var(--posh-fg)" }}
            />
          </div>

          <div className="rounded-lg border p-3 space-y-2" style={{ background: "rgba(var(--posh-wash-rgb),0.04)", borderColor: "var(--posh-border)" }}>
            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={whatsappConsent}
                onChange={(e) => setWhatsappConsent(e.target.checked)}
                className="w-4 h-4 mt-0.5 rounded accent-[color:var(--posh-primary)]"
              />
              <span className="text-xs" style={{ color: "var(--posh-fg-muted)" }}>
                <strong style={{ color: "var(--posh-fg)" }}>Enable WhatsApp Notifications</strong><br/>
                Get real-time order updates, price alerts, and support messages on WhatsApp
              </span>
            </label>
          </div>

          {error && <p className="text-red-400 text-xs">{error}</p>}
          <button type="submit" disabled={loading} className="posh-btn-solid w-full rounded-lg py-2.5 text-sm font-medium disabled:opacity-50">
            {loading ? "Saving..." : "Continue to KYC →"}
          </button>
        </form>
      )}

      <p className="text-center text-xs mt-6" style={{ color: "var(--posh-fg-muted)" }}>
        Already have an account?{" "}
        <Link href="/auth/login" className="font-medium hover:underline" style={{ color: "var(--posh-primary)" }}>Sign in</Link>
      </p>
    </>
  );
}
