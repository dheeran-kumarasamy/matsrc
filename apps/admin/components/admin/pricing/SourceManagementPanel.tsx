"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { adminApiPatch, adminApiPost } from "@/lib/api-client";
import type { PricingAdminSource } from "@/lib/pricing-admin-types";
import { formatCurrency } from "@/lib/currency";

function formatDateTime(value: string | null) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function pct(value: number | null) {
  if (value === null) return "—";
  return `${Math.round(value * 100)}%`;
}

function money(value: number) {
  return formatCurrency(value);
}

function getEnableBlockers(source: PricingAdminSource): string[] {
  const blockers: string[] = [];
  if (!source.tosReviewedAt) {
    blockers.push("ToS not reviewed");
  }
  if (!source.robotsAllowed) {
    blockers.push("Robots disallowed");
  }
  if (!source.configComplete) {
    blockers.push("Config incomplete (baseUrl + parser/Apify actor required)");
  }
  return blockers;
}

function getEnableBlockReason(source: PricingAdminSource): string | null {
  const blockers = getEnableBlockers(source);
  return blockers.length > 0 ? `Cannot enable: ${blockers.join("; ")}. Use Configure first.` : null;
}

export function SourceManagementPanel({ sources }: { sources: PricingAdminSource[] }) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<Record<string, string>>({});
  const [editingSource, setEditingSource] = useState<PricingAdminSource | null>(null);
  const [formBaseUrl, setFormBaseUrl] = useState("");
  const [formApifyActorId, setFormApifyActorId] = useState("");
  const [formCronExpression, setFormCronExpression] = useState("");
  const [formRobotsAllowed, setFormRobotsAllowed] = useState(false);
  const [formTosReviewed, setFormTosReviewed] = useState(false);
  const [formTosReviewNote, setFormTosReviewNote] = useState("");
  const [savingConfig, setSavingConfig] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);

  function openConfigModal(source: PricingAdminSource) {
    setEditingSource(source);
    setFormBaseUrl(source.baseUrl ?? "");
    setFormApifyActorId(source.apifyActorId ?? "");
    setFormCronExpression(source.cronExpression ?? "");
    setFormRobotsAllowed(Boolean(source.robotsAllowed));
    setFormTosReviewed(Boolean(source.tosReviewedAt));
    setFormTosReviewNote(source.tosReviewNote ?? "");
    setConfigError(null);
  }

  async function saveConfig(e: React.FormEvent) {
    e.preventDefault();
    if (!editingSource) return;
    setSavingConfig(true);
    setConfigError(null);
    setError(null);
    try {
      await adminApiPatch(`/admin/pricing/sources/${editingSource.id}/config`, {
        baseUrl: formBaseUrl.trim() || null,
        apifyActorId: formApifyActorId.trim() || null,
        cronExpression: formCronExpression.trim() || null,
        robotsAllowed: formRobotsAllowed,
        markTosReviewed: formTosReviewed,
        tosReviewNote: formTosReviewNote.trim() || null,
      });
      setEditingSource(null);
      router.refresh();
    } catch (err) {
      setConfigError(err instanceof Error ? err.message : "Failed to save source configuration.");
    } finally {
      setSavingConfig(false);
    }
  }

  async function runAction(id: string, action: "enable" | "disable" | "pause" | "resume") {
    setBusyId(id);
    setError(null);
    try {
      await adminApiPatch(`/admin/pricing/sources/${id}/status`, { action });
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Unable to ${action} source.`);
    } finally {
      setBusyId(null);
    }
  }

  async function testConnection(id: string) {
    setBusyId(id);
    setError(null);
    try {
      const result = await adminApiPost<{ ok: boolean; statusCode: number | null; errorMessage: string | null }>(
        `/admin/pricing/sources/${id}/test-connection`
      );
      setTestResult((prev) => ({
        ...prev,
        [id]: result.ok ? `OK (${result.statusCode})` : `Failed: ${result.errorMessage ?? result.statusCode ?? "unknown error"}`,
      }));
    } catch (err) {
      setTestResult((prev) => ({
        ...prev,
        [id]: err instanceof Error ? err.message : "Test failed to run",
      }));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="panel p-4">
      <h3 className="text-lg font-bold text-slate-950">Source Management</h3>
      <p className="mt-1 text-sm text-slate-600">
        Enable/disable/pause/resume scraping sources. Enabling requires ToS review, robots.txt allowance, and complete
        configuration (base URL + Apify actor). Every action is written to the audit log. Use the Endpoint Health panel
        below to force-run or view the run history of an individual endpoint for this source.
      </p>

      {error ? <p className="mt-2 text-xs font-semibold text-red-700">{error}</p> : null}

      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[900px] text-left text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
              <th className="py-2 pr-3">Source</th>
              <th className="py-2 pr-3">Status</th>
              <th className="py-2 pr-3">License Class</th>
              <th className="py-2 pr-3">ToS Reviewed</th>
              <th className="py-2 pr-3">Robots</th>
              <th className="py-2 pr-3">Schedule</th>
              <th className="py-2 pr-3">Last Run</th>
              <th className="py-2 pr-3">Success/Fail Rate</th>
              <th className="py-2 pr-3">Avg Duration</th>
              <th className="py-2 pr-3">Cost (Month / Projected)</th>
              <th className="py-2 pr-3">Rows</th>
              <th className="py-2 pr-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {sources.length === 0 ? (
              <tr>
                <td colSpan={12} className="py-6 text-center text-sm text-slate-500">
                  No sources configured yet.
                </td>
              </tr>
            ) : (
              sources.map((source) => (
                <tr key={source.id} className="border-b border-slate-100 align-top">
                  <td className="py-2 pr-3">
                    <p className="font-semibold text-slate-900">{source.name}</p>
                    <p className="text-xs text-slate-500">{source.code}</p>
                    {!source.isEnabled ? (
                      getEnableBlockers(source).map((blocker) => (
                        <p key={blocker} className="mt-0.5 text-xs font-semibold text-amber-700">
                          {blocker}
                        </p>
                      ))
                    ) : null}
                  </td>
                  <td className="py-2 pr-3">
                    <span
                      className={`rounded-full px-2 py-1 text-xs font-bold ${
                        source.isEnabled ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"
                      }`}
                    >
                      {source.isEnabled ? "ENABLED" : "DISABLED"}
                    </span>
                  </td>
                  <td className="py-2 pr-3">{source.licenseClass}</td>
                  <td className="py-2 pr-3">{formatDateTime(source.tosReviewedAt)}</td>
                  <td className="py-2 pr-3">{source.robotsAllowed ? "Allowed" : "Not Allowed"}</td>
                  <td className="py-2 pr-3">{source.cronExpression ?? "—"}</td>
                  <td className="py-2 pr-3">
                    {formatDateTime(source.lastRunAt)}
                    <p className="text-xs text-slate-500">{source.lastRunStatus ?? "—"}</p>
                    {source.lastError ? (
                      <p className="mt-1 max-w-[220px] truncate text-xs text-red-700" title={source.lastError}>
                        {source.lastError}
                      </p>
                    ) : null}
                  </td>
                  <td className="py-2 pr-3">
                    {pct(source.successRate)} / {pct(source.failureRate)}
                  </td>
                  <td className="py-2 pr-3">
                    {source.averageDurationMs !== null ? `${Math.round(source.averageDurationMs / 1000)}s` : "—"}
                  </td>
                  <td className="py-2 pr-3">
                    {money(source.costThisMonth)} / {money(source.projectedCost)}
                  </td>
                  <td className="py-2 pr-3">
                    <p>Collected: {source.rowsCollected}</p>
                    <p>Parsed: {source.rowsParsed}</p>
                  </td>
                  <td className="py-2 pr-3">
                    <div className="flex flex-wrap gap-1">
                      {source.isEnabled ? (
                        <>
                          <button
                            type="button"
                            disabled={busyId === source.id}
                            onClick={() => void runAction(source.id, "pause")}
                            className="rounded-lg border border-slate-300 px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                          >
                            Pause
                          </button>
                          <button
                            type="button"
                            disabled={busyId === source.id}
                            onClick={() => void runAction(source.id, "disable")}
                            className="rounded-lg border border-red-300 px-2 py-1 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
                          >
                            Disable
                          </button>
                        </>
                      ) : (
                        (() => {
                          const blockReason = getEnableBlockReason(source);
                          return (
                            <button
                              type="button"
                              disabled={busyId === source.id || blockReason !== null}
                              title={blockReason ?? "Enable source"}
                              onClick={() => void runAction(source.id, "enable")}
                              className="rounded-lg border border-emerald-300 px-2 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              Enable
                            </button>
                          );
                        })()
                      )}
                      <button
                        type="button"
                        disabled={busyId === source.id}
                        onClick={() => openConfigModal(source)}
                        className="rounded-lg border border-blue-300 px-2 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-50 disabled:opacity-50"
                      >
                        Configure
                      </button>
                      <button
                        type="button"
                        disabled={busyId === source.id}
                        onClick={() => void testConnection(source.id)}
                        className="rounded-lg border border-slate-300 px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                      >
                        Test Connection
                      </button>
                    </div>
                    {testResult[source.id] ? (
                      <p className="mt-1 text-xs text-slate-600">{testResult[source.id]}</p>
                    ) : null}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {editingSource ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm"
          onClick={() => setEditingSource(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Configure ${editingSource.name}`}
            className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h4 className="text-base font-bold text-slate-950">Configure Source: {editingSource.name}</h4>
                <p className="text-xs text-slate-500">
                  {editingSource.code} · {editingSource.scrapeMethod ?? editingSource.licenseClass}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingSource(null)}
                className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-100"
              >
                Close
              </button>
            </div>

            {configError ? (
              <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">{configError}</p>
            ) : null}

            <form onSubmit={(e) => void saveConfig(e)} className="mt-4 space-y-3 text-sm">
              <div>
                <label className="block text-xs font-semibold text-slate-700">Base URL</label>
                <input
                  type="url"
                  value={formBaseUrl}
                  onChange={(e) => setFormBaseUrl(e.target.value)}
                  placeholder="https://example.com/prices"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Apify Actor ID <span className="font-normal text-slate-500">(blank if using built-in native parser)</span>
                </label>
                <input
                  type="text"
                  value={formApifyActorId}
                  onChange={(e) => setFormApifyActorId(e.target.value)}
                  placeholder="apify/cheerio-scraper"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">Cron Schedule</label>
                <input
                  type="text"
                  value={formCronExpression}
                  onChange={(e) => setFormCronExpression(e.target.value)}
                  placeholder="0 1 * * *"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div className="flex flex-wrap gap-4 pt-1">
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                  <input
                    type="checkbox"
                    checked={formRobotsAllowed}
                    onChange={(e) => setFormRobotsAllowed(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300"
                  />
                  robots.txt allows scraping
                </label>
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                  <input
                    type="checkbox"
                    checked={formTosReviewed}
                    onChange={(e) => setFormTosReviewed(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300"
                  />
                  ToS reviewed & approved
                </label>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">ToS / Compliance Note</label>
                <input
                  type="text"
                  value={formTosReviewNote}
                  onChange={(e) => setFormTosReviewNote(e.target.value)}
                  placeholder="Reason / robots.txt & ToS check notes"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingSource(null)}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingConfig}
                  className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {savingConfig ? "Saving..." : "Save Configuration"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </section>
  );
}
