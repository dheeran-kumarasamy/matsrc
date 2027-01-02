"use client";

import { useMemo, useState } from "react";

export type ServiceDistrictOption = {
  id: string;
  code: string;
  name: string;
  stateName: string;
};

export type ServiceAreaSelection = {
  districtId: string;
  freightPerKmPerMt: string;
  estimatedDeliveryDays: string;
};

export type ServiceAreaFormValue = {
  dispatchDistrictId: string;
  dispatchPincode: string;
  serviceAreaMode: "STRICT_AREAS" | "RADIUS_AROUND_ORIGIN" | "";
  serviceRadiusKm: string;
  defaultFreightPerKmPerMt: string;
  servesAllDistricts: boolean;
  serviceAreas: ServiceAreaSelection[];
};

type Props = {
  districts: ServiceDistrictOption[];
  value: ServiceAreaFormValue;
  onChange: (next: ServiceAreaFormValue) => void;
  errors?: Record<string, string>;
};

export function ServiceAreaFields({ districts, value, onChange, errors = {} }: Props) {
  const [search, setSearch] = useState("");

  const selectedMap = useMemo(() => {
    const map = new Map<string, ServiceAreaSelection>();
    for (const area of value.serviceAreas) {
      map.set(area.districtId, area);
    }
    return map;
  }, [value.serviceAreas]);

  const districtById = useMemo(() => {
    const map = new Map<string, ServiceDistrictOption>();
    for (const d of districts) map.set(d.id, d);
    return map;
  }, [districts]);

  const filteredDistricts = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return districts;
    return districts.filter(
      (d) => d.name.toLowerCase().includes(q) || d.code.toLowerCase().includes(q)
    );
  }, [districts, search]);

  function toggleDistrict(districtId: string) {
    if (selectedMap.has(districtId)) {
      onChange({
        ...value,
        serviceAreas: value.serviceAreas.filter((a) => a.districtId !== districtId),
      });
    } else {
      onChange({
        ...value,
        serviceAreas: [
          ...value.serviceAreas,
          { districtId, freightPerKmPerMt: "", estimatedDeliveryDays: "" },
        ],
      });
    }
  }

  function updateAreaField(
    districtId: string,
    field: "freightPerKmPerMt" | "estimatedDeliveryDays",
    nextVal: string
  ) {
    onChange({
      ...value,
      serviceAreas: value.serviceAreas.map((a) =>
        a.districtId === districtId ? { ...a, [field]: nextVal } : a
      ),
    });
  }

  return (
    <div className="space-y-4 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
      <div>
        <h4 className="text-sm font-bold text-slate-900">Dispatch Origin &amp; Areas You Serve</h4>
        <p className="mt-0.5 text-xs text-slate-600">
          Required so AI ordering recommends your listings for matching delivery sites using distance and ₹/km per MT transport cost.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-xs font-semibold text-slate-700">
          <span>
            Primary Dispatch District <span className="text-red-500">*</span>
          </span>
          <select
            value={value.dispatchDistrictId}
            onChange={(e) => {
              const nextDispatch = e.target.value;
              const alreadyListed = selectedMap.has(nextDispatch);
              onChange({
                ...value,
                dispatchDistrictId: nextDispatch,
                serviceAreas:
                  nextDispatch && !alreadyListed
                    ? [
                        ...value.serviceAreas,
                        { districtId: nextDispatch, freightPerKmPerMt: "", estimatedDeliveryDays: "" },
                      ]
                    : value.serviceAreas,
              });
            }}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900"
          >
            <option value="">Select dispatch district…</option>
            {districts.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} ({d.stateName})
              </option>
            ))}
          </select>
          {errors.dispatchDistrictId ? (
            <span className="block text-xs font-normal text-red-600">{errors.dispatchDistrictId}</span>
          ) : null}
        </label>

        <label className="space-y-1 text-xs font-semibold text-slate-700">
          <span>Dispatch Pincode (optional)</span>
          <input
            value={value.dispatchPincode}
            onChange={(e) => onChange({ ...value, dispatchPincode: e.target.value })}
            placeholder="e.g. 641004"
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900"
          />
        </label>
      </div>

      <div className="space-y-2">
        <p className="text-xs font-semibold text-slate-700">
          Confirm Your Service Coverage <span className="text-red-500">*</span>
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          <label
            className={`flex cursor-pointer items-start gap-2 rounded-lg border p-3 text-xs ${
              value.serviceAreaMode === "STRICT_AREAS"
                ? "border-blue-600 bg-blue-50 text-blue-950"
                : "border-slate-200 bg-white text-slate-700"
            }`}
          >
            <input
              type="radio"
              name="serviceAreaMode"
              checked={value.serviceAreaMode === "STRICT_AREAS"}
              onChange={() =>
                onChange({ ...value, serviceAreaMode: "STRICT_AREAS", serviceRadiusKm: "" })
              }
              className="mt-0.5"
            />
            <span>
              <span className="block font-semibold">Strictly listed areas only</span>
              <span className="block text-[11px] opacity-80">
                Hide my quotes from orders outside the districts selected below.
              </span>
            </span>
          </label>

          <label
            className={`flex cursor-pointer items-start gap-2 rounded-lg border p-3 text-xs ${
              value.serviceAreaMode === "RADIUS_AROUND_ORIGIN"
                ? "border-blue-600 bg-blue-50 text-blue-950"
                : "border-slate-200 bg-white text-slate-700"
            }`}
          >
            <input
              type="radio"
              name="serviceAreaMode"
              checked={value.serviceAreaMode === "RADIUS_AROUND_ORIGIN"}
              onChange={() => onChange({ ...value, serviceAreaMode: "RADIUS_AROUND_ORIGIN" })}
              className="mt-0.5"
            />
            <span>
              <span className="block font-semibold">Serve within distance radius</span>
              <span className="block text-[11px] opacity-80">
                Deliver to any site within X km of my dispatch location (plus listed areas).
              </span>
            </span>
          </label>
        </div>
        {errors.serviceAreaMode ? (
          <p className="text-xs text-red-600">{errors.serviceAreaMode}</p>
        ) : null}

        {value.serviceAreaMode === "RADIUS_AROUND_ORIGIN" ? (
          <label className="block max-w-xs space-y-1 text-xs font-semibold text-slate-700">
            <span>
              Maximum Service Radius (km) <span className="text-red-500">*</span>
            </span>
            <input
              type="number"
              min={1}
              max={2000}
              value={value.serviceRadiusKm}
              onChange={(e) => onChange({ ...value, serviceRadiusKm: e.target.value })}
              placeholder="e.g. 120"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900"
            />
            {errors.serviceRadiusKm ? (
              <span className="block text-xs font-normal text-red-600">{errors.serviceRadiusKm}</span>
            ) : null}
          </label>
        ) : null}
      </div>

      <label className="block max-w-xs space-y-1 text-xs font-semibold text-slate-700">
        <span>Default Transport Rate (₹ / km per MT)</span>
        <input
          type="number"
          min={0}
          step="0.01"
          value={value.defaultFreightPerKmPerMt}
          onChange={(e) => onChange({ ...value, defaultFreightPerKmPerMt: e.target.value })}
          placeholder="e.g. 12.50"
          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900"
        />
        <span className="block text-[11px] font-normal text-slate-500">
          Used as: rate × road km × weight (MT). Can be overridden per district below.
        </span>
      </label>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-semibold text-slate-700">
            Areas You Serve <span className="text-red-500">*</span>{" "}
            <span className="font-normal text-slate-500">({value.serviceAreas.length} selected)</span>
          </p>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter districts…"
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-800"
          />
        </div>

        <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto rounded-lg border border-slate-200 bg-white p-2">
          {filteredDistricts.map((d) => {
            const active = selectedMap.has(d.id);
            return (
              <button
                key={d.id}
                type="button"
                onClick={() => toggleDistrict(d.id)}
                className={`rounded-full border px-2.5 py-1 text-xs font-medium transition ${
                  active
                    ? "border-blue-700 bg-blue-700 text-white"
                    : "border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-400"
                }`}
              >
                {d.name}
              </button>
            );
          })}
        </div>
        {errors.serviceAreas ? <p className="text-xs text-red-600">{errors.serviceAreas}</p> : null}

        {value.serviceAreas.length > 0 ? (
          <div className="space-y-1.5">
            <p className="text-[11px] font-semibold text-slate-600">
              Optional per-district rate &amp; delivery-day overrides
            </p>
            <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
              {value.serviceAreas.map((area) => {
                const dist = districtById.get(area.districtId);
                return (
                  <div
                    key={area.districtId}
                    className="grid grid-cols-1 items-center gap-2 px-3 py-2 text-xs sm:grid-cols-[1fr_140px_120px_auto]"
                  >
                    <span className="font-semibold text-slate-800">{dist?.name ?? area.districtId}</span>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={area.freightPerKmPerMt}
                      onChange={(e) =>
                        updateAreaField(area.districtId, "freightPerKmPerMt", e.target.value)
                      }
                      placeholder="₹/km/MT override"
                      className="rounded border border-slate-300 px-2 py-1 text-xs"
                    />
                    <input
                      type="number"
                      min={0}
                      max={90}
                      value={area.estimatedDeliveryDays}
                      onChange={(e) =>
                        updateAreaField(area.districtId, "estimatedDeliveryDays", e.target.value)
                      }
                      placeholder="Lead days"
                      className="rounded border border-slate-300 px-2 py-1 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => toggleDistrict(area.districtId)}
                      className="text-xs font-semibold text-rose-600 hover:underline"
                    >
                      Remove
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

