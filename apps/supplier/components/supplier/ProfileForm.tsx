"use client";

import axios from "axios";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  ServiceAreaFields,
  type ServiceAreaFormValue,
  type ServiceDistrictOption,
} from "./ServiceAreaFields";

type ProfileFormProps = {
  initial: {
    companyName: string;
    contactName: string;
    email: string;
    phone: string;
    whatsappNumber: string;
    bisLicenceNo: string;
    region: string;
  } & ServiceAreaFormValue;
  availableDistricts: ServiceDistrictOption[];
};

export function ProfileForm({ initial, availableDistricts }: ProfileFormProps) {
  const router = useRouter();
  const { update } = useSession();
  const [form, setForm] = useState(initial);
  const [status, setStatus] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setStatus(null);
    setErrorMessage(null);

    const errs: Record<string, string> = {};
    if (!form.dispatchDistrictId) errs.dispatchDistrictId = "Required";
    if (!form.serviceAreaMode) errs.serviceAreaMode = "Please confirm strict areas or radius";
    if (
      form.serviceAreaMode === "RADIUS_AROUND_ORIGIN" &&
      (!form.serviceRadiusKm || Number(form.serviceRadiusKm) <= 0)
    ) {
      errs.serviceRadiusKm = "Enter a valid radius in km";
    }
    if (form.serviceAreas.length === 0) {
      errs.serviceAreas = "Select at least one serviceable district";
    }
    setFieldErrors(errs);
    if (Object.keys(errs).length > 0) return;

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

  function updateField<K extends keyof typeof form>(field: K, value: (typeof form)[K]) {
    setStatus(null);
    setErrorMessage(null);
    setForm((prev) => ({ ...prev, [field]: value }));
  }

  return (
    <section className="panel p-5">
      <h3 className="text-xl font-extrabold text-slate-900">Company Profile</h3>
      <p className="mt-1 text-sm text-slate-600">Maintain the supplier entity, dispatch location, and serviceable areas.</p>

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
        <div className="md:col-span-2">
          <ServiceAreaFields
            districts={availableDistricts}
            value={{
              dispatchDistrictId: form.dispatchDistrictId,
              dispatchPincode: form.dispatchPincode,
              serviceAreaMode: form.serviceAreaMode,
              serviceRadiusKm: form.serviceRadiusKm,
              defaultFreightPerKmPerMt: form.defaultFreightPerKmPerMt,
              servesAllDistricts: form.servesAllDistricts,
              serviceAreas: form.serviceAreas,
            }}
            errors={fieldErrors}
            onChange={(next) => {
              setStatus(null);
              setErrorMessage(null);
              setFieldErrors({});
              setForm((prev) => ({ ...prev, ...next }));
            }}
          />
        </div>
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