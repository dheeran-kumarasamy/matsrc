"use client";

import { useState } from "react";
import { AdminApiError, adminApiPost } from "@/lib/api-client";
import { StepUpModal } from "./StepUpModal";

type RevealedPiiPayload = {
  email?: string | null;
  phone?: string | null;
  whatsappNumber?: string | null;
  gstin?: string | null;
  bisLicenceNo?: string | null;
};

export function RevealPiiCard({
  targetType,
  targetId,
  initialMasked = false,
  initialData,
  title = "Contact & Compliance PII",
}: {
  targetType: "vendor" | "buyer";
  targetId: string;
  initialMasked?: boolean;
  initialData: RevealedPiiPayload;
  title?: string;
}) {
  const [data, setData] = useState<RevealedPiiPayload>(initialData);
  const [revealed, setRevealed] = useState(!initialMasked);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stepUpOpen, setStepUpOpen] = useState(false);

  async function handleReveal() {
    setLoading(true);
    setError(null);
    try {
      const fields = ["email", "phone", "whatsappNumber", "gstin"];
      if (targetType === "vendor") fields.push("bisLicenceNo");
      const res = await adminApiPost<RevealedPiiPayload>("/admin/pii/reveal", {
        targetType,
        targetId,
        fields,
      });
      setData(res);
      setRevealed(true);
    } catch (err) {
      if (err instanceof AdminApiError && err.code === "STEP_UP_REQUIRED") {
        setStepUpOpen(true);
      } else {
        setError(err instanceof Error ? err.message : "Failed to reveal PII");
      }
    } finally {
      setLoading(false);
    }
  }

  function handleHide() {
    setData(initialData);
    setRevealed(false);
    setError(null);
  }

  return (
    <section className="panel p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="text-sm font-bold text-slate-950">{title}</h4>
          <p className="text-xs text-slate-500">
            {revealed
              ? initialMasked
                ? "Unmasked PII revealed (audit-logged)."
                : "PII masking enforcement is currently disabled."
              : "Masked by default. Revealing records an immutable audit event."}
          </p>
        </div>
        {initialMasked ? (
          revealed ? (
            <button
              type="button"
              onClick={handleHide}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
            >
              Hide PII
            </button>
          ) : (
            <button
              type="button"
              disabled={loading}
              onClick={() => void handleReveal()}
              className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {loading ? "Revealing…" : "Reveal PII"}
            </button>
          )
        ) : null}
      </div>

      {error ? (
        <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">{error}</p>
      ) : null}

      <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2">
          <dt className="font-semibold text-slate-500">Email</dt>
          <dd className="mt-0.5 font-mono text-slate-900 break-all">{data.email || "—"}</dd>
        </div>
        <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2">
          <dt className="font-semibold text-slate-500">Phone</dt>
          <dd className="mt-0.5 font-mono text-slate-900">{data.phone || "—"}</dd>
        </div>
        {targetType === "vendor" ? (
          <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2">
            <dt className="font-semibold text-slate-500">WhatsApp</dt>
            <dd className="mt-0.5 font-mono text-slate-900">{data.whatsappNumber || "—"}</dd>
          </div>
        ) : null}
        <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2">
          <dt className="font-semibold text-slate-500">GSTIN</dt>
          <dd className="mt-0.5 font-mono text-slate-900">{data.gstin || "—"}</dd>
        </div>
        {targetType === "vendor" ? (
          <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2">
            <dt className="font-semibold text-slate-500">BIS Licence</dt>
            <dd className="mt-0.5 font-mono text-slate-900">{data.bisLicenceNo || "—"}</dd>
          </div>
        ) : null}
      </dl>

      <StepUpModal
        open={stepUpOpen}
        title="Verify Identity to Reveal PII"
        onClose={() => setStepUpOpen(false)}
        onSuccess={() => {
          setStepUpOpen(false);
          void handleReveal();
        }}
      />
    </section>
  );
}

