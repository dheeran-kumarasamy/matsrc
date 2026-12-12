"use client";

import axios from "axios";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { useState } from "react";

type ProfileFormProps = {
  initial: {
    companyName: string;
    contactName: string;
    email: string;
    phone: string;
    whatsappNumber: string;
    bisLicenceNo: string;
    region: string;
  };
};

export function ProfileForm({ initial }: ProfileFormProps) {
  const router = useRouter();
  const { update } = useSession();
  const [form, setForm] = useState(initial);
  const [status, setStatus] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setStatus(null);
    setErrorMessage(null);

    try {
      const response = await axios.patch("/api/supplier/profile", form);
      const savedProfile = response.data?.profile;
      if (savedProfile) {
        setForm(savedProfile);
      }
      // Refresh the NextAuth JWT session from Postgres so an updated email or
      // contact name never leaves the browser holding a stale session email.
      await update();
      setStatus("saved");
      router.refresh();
    } catch (error: any) {
      const apiMessage = error?.response?.data?.message;
      setErrorMessage(typeof apiMessage === "string" && apiMessage.trim() ? apiMessage : null);
      setStatus("error");
    }
  }

  function updateField(field: keyof typeof form, value: string) {
    setStatus(null);
    setErrorMessage(null);
    setForm((prev) => ({ ...prev, [field]: value }));
  }

  return (
    <section className="panel p-5">
      <h3 className="text-xl font-extrabold text-slate-900">Company Profile</h3>
      <p className="mt-1 text-sm text-slate-600">Maintain the supplier entity and contact details stored in Prisma.</p>

      <form onSubmit={onSubmit} className="mt-4 grid gap-3 md:grid-cols-2">
        <label className="space-y-1 text-sm text-slate-700">
          <span>Company Name</span>
          <input value={form.companyName} onChange={(e) => updateField("companyName", e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
        </label>
        <label className="space-y-1 text-sm text-slate-700">
          <span>Contact Name</span>
          <input value={form.contactName} onChange={(e) => updateField("contactName", e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
        </label>
        <label className="space-y-1 text-sm text-slate-700">
          <span>Email</span>
          <input value={form.email} onChange={(e) => updateField("email", e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
        </label>
        <label className="space-y-1 text-sm text-slate-700">
          <span>Phone</span>
          <input value={form.phone} onChange={(e) => updateField("phone", e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
        </label>
        <label className="space-y-1 text-sm text-slate-700">
          <span>WhatsApp Number</span>
          <input value={form.whatsappNumber} onChange={(e) => updateField("whatsappNumber", e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
        </label>
        <label className="space-y-1 text-sm text-slate-700">
          <span>BIS Licence Number</span>
          <input value={form.bisLicenceNo} onChange={(e) => updateField("bisLicenceNo", e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
        </label>
        <label className="space-y-1 text-sm text-slate-700 md:col-span-2">
          <span>Operating Region / State</span>
          <input
            value={form.region}
            onChange={(e) => updateField("region", e.target.value)}
            placeholder="e.g. Tamil Nadu"
            className="w-full rounded-lg border border-slate-300 px-3 py-2"
          />
          <span className="block text-[11px] text-slate-400">
            Used to power the Regional Price Comparison report. Enter your primary operating state or region.
          </span>
        </label>
        <div className="md:col-span-2">
          <button type="submit" className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-bold text-white">
            Save Profile
          </button>
        </div>
      </form>

      {status === "saved" ? <p className="mt-3 text-sm font-semibold text-emerald-700">Profile saved successfully.</p> : null}
      {status === "error" ? (
        <p className="mt-3 text-sm font-semibold text-red-700">
          {errorMessage || "Unable to save profile right now."}
        </p>
      ) : null}
    </section>
  );
}