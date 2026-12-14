"use client";

import Link from "next/link";
import { useState } from "react";
import { AdminApiError, adminApiGet, adminApiPost } from "@/lib/api-client";
import { formatCurrency } from "@/lib/currency";
import { StepUpModal } from "./StepUpModal";

export type AdminApprovalItem = {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  amountInr: string | number | null;
  payload: Record<string, unknown>;
  status: "PENDING" | "APPROVED" | "REJECTED" | "EXPIRED" | "EXECUTED";
  reason: string | null;
  expiresAt: string;
  decidedAt: string | null;
  executedAt: string | null;
  createdAt: string;
  requestedBy: { id: string; name: string | null; email: string | null } | null;
  approvedBy: { id: string; name: string | null; email: string | null } | null;
  rejectedBy: { id: string; name: string | null; email: string | null } | null;
};

const STATUS_FILTERS = ["ALL", "PENDING", "APPROVED", "EXECUTED", "REJECTED", "EXPIRED"] as const;

const BADGE_CLASSES: Record<AdminApprovalItem["status"], string> = {
  PENDING: "bg-amber-100 text-amber-800",
  APPROVED: "bg-emerald-100 text-emerald-800",
  EXECUTED: "bg-slate-200 text-slate-800",
  REJECTED: "bg-red-100 text-red-700",
  EXPIRED: "bg-slate-100 text-slate-600",
};

type PendingAction =
  | { type: "approve"; id: string }
  | { type: "reject"; id: string; reason?: string }
  | { type: "execute"; item: AdminApprovalItem };

export function AdminApprovalsBoard({
  initialApprovals,
  currentAdminId,
}: {
  initialApprovals: AdminApprovalItem[];
  currentAdminId: string;
}) {
  const [approvals, setApprovals] = useState<AdminApprovalItem[]>(initialApprovals);
  const [filter, setFilter] = useState<(typeof STATUS_FILTERS)[number]>("PENDING");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingStepUpAction, setPendingStepUpAction] = useState<PendingAction | null>(null);

  async function refreshList() {
    const next = await adminApiGet<AdminApprovalItem[]>("/admin/approvals");
    setApprovals(next);
  }

  async function runAction(action: PendingAction) {
    setError(null);
    setNotice(null);
    const id = action.type === "execute" ? action.item.id : action.id;
    setBusyId(id);

    try {
      if (action.type === "approve") {
        await adminApiPost(`/admin/approvals/${encodeURIComponent(id)}/approve`);
        setNotice("Approval recorded. You can now execute the payout or let the requester complete it.");
      } else if (action.type === "reject") {
        await adminApiPost(`/admin/approvals/${encodeURIComponent(id)}/reject`, {
          reason: action.reason?.trim() || "Rejected by second admin reviewer",
        });
        setNotice("Approval request rejected.");
      } else if (action.type === "execute") {
        const p = action.item.payload || {};
        await adminApiPost(`/admin/supplier-invoices/${encodeURIComponent(action.item.entityId)}/payments`, {
          amount: Number(p.amount ?? action.item.amountInr ?? 0),
          paymentDate: typeof p.paymentDate === "string" ? p.paymentDate : new Date().toISOString(),
          paymentMethod: typeof p.paymentMethod === "string" ? p.paymentMethod : undefined,
          paymentReference: typeof p.paymentReference === "string" ? p.paymentReference : undefined,
          remarks: typeof p.remarks === "string" ? p.remarks : undefined,
          approvalId: action.item.id,
        });
        setNotice("Four-eyes approved payout executed and marked EXECUTED.");
      }
      await refreshList();
    } catch (err) {
      if (err instanceof AdminApiError && err.code === "STEP_UP_REQUIRED") {
        setPendingStepUpAction(action);
      } else {
        setError(err instanceof Error ? err.message : "Action failed");
      }
    } finally {
      setBusyId(null);
    }
  }

  const visible = filter === "ALL" ? approvals : approvals.filter((a) => a.status === filter);

  return (
    <div className="space-y-4">
      <div className="panel flex flex-wrap items-center justify-between gap-3 p-4">
        <div>
          <h1 className="text-xl font-extrabold text-slate-950">Four-Eyes Approvals</h1>
          <p className="text-xs text-slate-600">
            Dual-control authorization for high-value supplier payouts and privileged admin changes. Self-approval is blocked by policy.
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {STATUS_FILTERS.map((status) => (
            <button
              key={status}
              type="button"
              onClick={() => setFilter(status)}
              className={`rounded-lg px-3 py-1.5 text-xs font-bold ${
                filter === status ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"
              }`}
            >
              {status}
            </button>
          ))}
        </div>
      </div>

      {error ? (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-semibold text-red-700">
          {error}
        </div>
      ) : null}
      {notice ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-800">
          {notice}
        </div>
      ) : null}

      <section className="panel divide-y divide-slate-200">
        {visible.length === 0 ? (
          <p className="p-6 text-sm text-slate-500">No {filter === "ALL" ? "" : filter.toLowerCase()} approval requests.</p>
        ) : (
          visible.map((item) => {
            const isSelf = item.requestedBy?.id === currentAdminId;
            const amountValue = item.amountInr !== null && item.amountInr !== undefined ? Number(item.amountInr) : null;
            return (
              <article key={item.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-slate-950">{item.action}</span>
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${BADGE_CLASSES[item.status]}`}>
                      {item.status}
                    </span>
                    {amountValue !== null && Number.isFinite(amountValue) ? (
                      <span className="text-xs font-bold text-slate-800">{formatCurrency(amountValue)}</span>
                    ) : null}
                  </div>
                  <p className="text-xs text-slate-600">
                    Target: <span className="font-mono">{item.entityType}</span>{" "}
                    {item.entityType === "SupplierInvoice" ? (
                      <Link href={`/supplier-invoices/${item.entityId}`} className="font-mono underline hover:text-slate-900">
                        {item.entityId}
                      </Link>
                    ) : (
                      <span className="font-mono">{item.entityId}</span>
                    )}
                  </p>
                  <p className="text-xs text-slate-500">
                    Requested by: <strong>{item.requestedBy?.name || item.requestedBy?.email || "Unknown"}</strong> ·{" "}
                    Expires {new Date(item.expiresAt).toLocaleString("en-IN")}
                  </p>
                  {item.approvedBy ? (
                    <p className="text-xs text-emerald-700">
                      Approved by {item.approvedBy.name || item.approvedBy.email}
                    </p>
                  ) : null}
                  {item.rejectedBy ? (
                    <p className="text-xs text-red-700">
                      Rejected by {item.rejectedBy.name || item.rejectedBy.email}
                      {item.reason ? ` (${item.reason})` : ""}
                    </p>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {item.status === "PENDING" ? (
                    isSelf ? (
                      <span className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800">
                        Awaiting second admin
                      </span>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={busyId === item.id}
                          onClick={() => void runAction({ type: "approve", id: item.id })}
                          className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                        >
                          {busyId === item.id ? "…" : "Approve"}
                        </button>
                        <button
                          type="button"
                          disabled={busyId === item.id}
                          onClick={() => {
                            const reason = window.prompt("Optional rejection reason:") ?? "";
                            void runAction({ type: "reject", id: item.id, reason });
                          }}
                          className="rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs font-bold text-red-700 hover:bg-red-50 disabled:opacity-50"
                        >
                          Reject
                        </button>
                      </>
                    )
                  ) : null}

                  {item.status === "APPROVED" && item.action === "SUPPLIER_PAYOUT" && item.entityType === "SupplierInvoice" ? (
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => void runAction({ type: "execute", item })}
                      className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                      {busyId === item.id ? "Executing…" : "Execute Approved Payout"}
                    </button>
                  ) : null}
                </div>
              </article>
            );
          })
        )}
      </section>

      <StepUpModal
        open={Boolean(pendingStepUpAction)}
        title="Verify Identity for Four-Eyes Action"
        onClose={() => setPendingStepUpAction(null)}
        onSuccess={() => {
          const action = pendingStepUpAction;
          setPendingStepUpAction(null);
          if (action) void runAction(action);
        }}
      />
    </div>
  );
}

