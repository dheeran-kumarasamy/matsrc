"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  MapPin,
  RotateCcw,
  Send,
  Sparkles,
  X,
} from "lucide-react";

import { ApiError, builderApiGet, builderApiPatch, builderApiPost } from "@/lib/api";
import { getSupplierDisplayName } from "@/lib/supplier-display";

import PriceHistoryChart from "./PriceHistoryChart";
import PriceIntelligenceCard from "./PriceIntelligenceCard";
import RiskPanel from "./RiskPanel";
import SiteStep from "./SiteStep";
import SourcingItemOptionsCard from "./SourcingItemOptionsCard";
import SourcingProgressRail from "./SourcingProgressRail";
import {
  formatInr,
  type ItemGroupView,
  type ProductMatchView,
  type RequirementView,
  type SessionResponse,
  type SiteChoice,
  type SiteSelectionReason,
  type SourcingDecisionView,
  type SourcingStage,
  type StoredRecommendationView,
  type TurnResponse,
} from "./types";

const EXAMPLES = [
  "i want 8mm steel 2 tonnes in coimbatore",
  "8mm 100kg and 10mm 500kg",
  "20 tonnes 12mm TMT steel to Salem",
];

type ChatMessage = {
  role: "user" | "assistant";
  content: string;
  at: string;
};

type Props = {
  initialSession?: SessionResponse | null;
  prefill?: { material?: string | null; siteId?: string | null } | null;
};

export default function SourcingAssistant({ initialSession = null, prefill = null }: Props) {
  const [sessionId, setSessionId] = useState<string | null>(initialSession?.id ?? null);
  // Top composer is strictly for starting a NEW overall requirement search.
  const [topSearchInput, setTopSearchInput] = useState(
    !initialSession && prefill?.material ? prefill.material : ""
  );
  // Bottom reply composer keeps the user inside the active chat flow.
  const [replyInput, setReplyInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [stage, setStage] = useState<SourcingStage | null>(
    initialSession
      ? initialSession.recommendations.length > 0
        ? "RECOMMENDED"
        : "COLLECTING"
      : null
  );
  const [requirement, setRequirement] = useState<RequirementView | null>(
    initialSession?.requirement ?? null
  );
  const [conversation, setConversation] = useState<ChatMessage[]>(
    initialSession?.conversation ?? []
  );
  const [matches, setMatches] = useState<ProductMatchView[]>(
    initialSession?.candidateProducts ?? []
  );
  const [supplierCount, setSupplierCount] = useState(
    initialSession?.candidateSuppliers.length ?? 0
  );
  const [recommendations, setRecommendations] = useState<StoredRecommendationView[]>(
    initialSession?.recommendations ?? []
  );
  const [itemGroups, setItemGroups] = useState<ItemGroupView[]>(
    initialSession?.itemGroups ?? []
  );
  const [selectedByItem, setSelectedByItem] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const group of initialSession?.itemGroups ?? []) {
      const firstPriced = group.recommendations.find((r) => r.estimatedLandedCost !== null);
      if (firstPriced) initial[group.itemKey] = firstPriced.id;
    }
    return initial;
  });
  const [confirmedMessage, setConfirmedMessage] = useState<string | null>(
    initialSession?.confirmedAt ? "This sourcing request has already been confirmed." : null
  );
  const [showMarketDetails, setShowMarketDetails] = useState(false);
  const [decision, setDecision] = useState<SourcingDecisionView | null>(null);

  // Location-aware site state (server is authoritative).
  const [sitesLoading, setSitesLoading] = useState(true);
  const [siteId, setSiteId] = useState<string | null>(initialSession?.siteId ?? null);
  const [siteName, setSiteName] = useState<string | null>(initialSession?.siteName ?? null);
  const [siteLocation, setSiteLocation] = useState<string | null>(
    initialSession?.siteLocation ?? null
  );
  const [siteSelectionReason, setSiteSelectionReason] = useState<SiteSelectionReason>(
    initialSession?.siteSelectionReason ?? "NO_SITE"
  );
  const [requestedLocation, setRequestedLocation] = useState<string | null>(
    initialSession?.requestedLocation ?? null
  );
  const [matchingSites, setMatchingSites] = useState<SiteChoice[]>(
    initialSession?.matchingSites ?? []
  );
  const [allSites, setAllSites] = useState<SiteChoice[]>(initialSession?.allSites ?? []);
  const [savingSiteId, setSavingSiteId] = useState<string | null>(null);
  const [showSiteOverride, setShowSiteOverride] = useState(false);

  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (conversation.length > 0) {
      chatEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [conversation.length, itemGroups.length, confirmedMessage]);

  const applySessionSnapshot = useCallback((session: SessionResponse) => {
    setSiteId(session.siteId);
    setSiteName(session.siteName);
    setSiteLocation(session.siteLocation);
    setSiteSelectionReason(session.siteSelectionReason);
    setRequestedLocation(session.requestedLocation);
    setMatchingSites(session.matchingSites);
    setAllSites(session.allSites);
    setRequirement(session.requirement);
    setConversation(session.conversation);
    setRecommendations(session.recommendations);

    const groups: ItemGroupView[] =
      session.itemGroups && session.itemGroups.length > 0
        ? session.itemGroups
        : session.recommendations.length > 0
          ? [
              {
                itemKey: "item-0",
                label:
                  [session.requirement.specification, session.requirement.material]
                    .filter(Boolean)
                    .join(" ") || "Requested item",
                material: session.requirement.material,
                specification: session.requirement.specification,
                brand: session.requirement.brand,
                requestedQuantity: session.requirement.quantity,
                requestedUnit: session.requirement.unit,
                effectiveQuantity: session.recommendations[0]?.quantity ?? session.requirement.quantity,
                effectiveUnit: session.recommendations[0]?.unit ?? session.requirement.unit,
                convertedNote: null,
                recommendations: session.recommendations,
              },
            ]
          : [];
    setItemGroups(groups);

    // Preserve valid prior selections per item; default newly appearing priced groups to rank #1.
    setSelectedByItem((prev) => {
      const next: Record<string, string> = {};
      for (const group of groups) {
        const prevId = prev[group.itemKey];
        if (prevId && group.recommendations.some((r) => r.id === prevId && r.estimatedLandedCost !== null)) {
          next[group.itemKey] = prevId;
        } else {
          const firstPriced = group.recommendations.find((r) => r.estimatedLandedCost !== null);
          if (firstPriced) next[group.itemKey] = firstPriced.id;
        }
      }
      return next;
    });

    return session;
  }, []);

  const refreshSession = useCallback(
    async (id: string) => {
      const session = await builderApiGet<SessionResponse>(`/sourcing/sessions/${id}`);
      return applySessionSnapshot(session);
    },
    [applySessionSnapshot]
  );

  // Load active sites before any session exists so inline site buttons work right away.
  useEffect(() => {
    if (sessionId) {
      setSitesLoading(false);
      return;
    }
    let active = true;
    builderApiGet<
      Array<{ id: string; name: string; city: string | null; state: string | null; status: string }>
    >("/sites")
      .then((data) => {
        if (!active) return;
        setAllSites(
          data
            .filter((s) => s.status === "ACTIVE")
            .map((s) => ({
              id: s.id,
              name: s.name,
              location: [s.city, s.state].filter(Boolean).join(", ") || null,
            }))
        );
      })
      .catch(() => {
        if (active) setAllSites([]);
      })
      .finally(() => {
        if (active) setSitesLoading(false);
      });
    return () => {
      active = false;
    };
  }, [sessionId]);

  const createNewSession = useCallback(async (): Promise<string> => {
    const created = await builderApiPost<{ id: string }>("/sourcing/sessions", {
      siteId: prefill?.siteId ?? undefined,
    });
    setSessionId(created.id);
    return created.id;
  }, [prefill?.siteId]);

  const resetClientState = useCallback(() => {
    setSessionId(null);
    setReplyInput("");
    setBusy(false);
    setSubmitting(false);
    setError(null);
    setStage(null);
    setRequirement(null);
    setConversation([]);
    setMatches([]);
    setSupplierCount(0);
    setRecommendations([]);
    setItemGroups([]);
    setSelectedByItem({});
    setConfirmedMessage(null);
    setShowMarketDetails(false);
    setDecision(null);
    setSiteId(null);
    setSiteName(null);
    setSiteLocation(null);
    setSiteSelectionReason("NO_SITE");
    setRequestedLocation(null);
    setMatchingSites([]);
    setShowSiteOverride(false);
  }, []);

  const sendMessageOnSession = useCallback(
    async (targetSessionId: string, message: string) => {
      const trimmed = message.trim();
      if (!trimmed) return;

      setBusy(true);
      setError(null);

      // Optimistically append the user's bubble so the chat feels immediate.
      setConversation((prev) => [
        ...prev,
        { role: "user", content: trimmed, at: new Date().toISOString() },
      ]);

      try {
        const result = await builderApiPost<TurnResponse>(
          `/sourcing/sessions/${targetSessionId}/message`,
          { message: trimmed }
        );

        setStage(result.stage);
        setRequirement(result.requirement);
        setMatches(result.productMatches);
        setSupplierCount(result.suppliers.length);
        setDecision(result.decision ?? null);
        setReplyInput("");

        // Re-read the authoritative persisted session (DB recommendation IDs,
        // grouped item options, conversation transcript, and location-matched sites).
        await refreshSession(targetSessionId);
      } catch (caught) {
        if (caught instanceof ApiError && caught.status === 429) {
          setError("You're sending requests too quickly. Please wait a moment and try again.");
        } else if (caught instanceof ApiError && caught.status === 409) {
          resetClientState();
          setError(caught.message);
        } else {
          setError("I couldn't complete that sourcing request. Please try again.");
        }
      } finally {
        setBusy(false);
      }
    },
    [refreshSession, resetClientState]
  );

  // Top search bar ALWAYS starts a brand-new overall requirement search.
  async function startNewSearchAndSend(query: string) {
    const trimmed = query.trim();
    if (!trimmed || busy) return;
    resetClientState();
    setTopSearchInput("");
    setBusy(true);
    setError(null);
    try {
      const freshId = await createNewSession();
      await sendMessageOnSession(freshId, trimmed);
    } catch {
      setError("I couldn't start a new sourcing request. Please try again.");
      setBusy(false);
    }
  }

  // Bottom reply box ALWAYS continues the current interactive chat session.
  async function sendFollowUp(message: string) {
    const trimmed = message.trim();
    if (!trimmed || busy) return;
    if (!sessionId) {
      await startNewSearchAndSend(trimmed);
      return;
    }
    await sendMessageOnSession(sessionId, trimmed);
  }

  const selectSite = useCallback(
    async (chosenSiteId: string, options?: { autoContinue?: boolean }) => {
      setSavingSiteId(chosenSiteId);
      try {
        const id = sessionId ?? (await createNewSession());
        const updated = await builderApiPatch<{
          siteId: string | null;
          siteName: string | null;
          siteSelectionReason: SiteSelectionReason;
        }>(`/sourcing/sessions/${id}`, { siteId: chosenSiteId });
        const chosenSite = allSites.find((s) => s.id === updated.siteId) ?? null;
        setSiteId(updated.siteId);
        setSiteName(updated.siteName);
        setSiteLocation(chosenSite?.location ?? null);
        setSiteSelectionReason(updated.siteSelectionReason);
        if (updated.siteSelectionReason !== "USER_OVERRIDE") setShowSiteOverride(false);

        // Zero-friction handoff: if the user typed "8mm 100kg and 10mm 500kg"
        // (no city yet) and then clicked a site button, immediately continue
        // the chat with that site's city so all-brand options load right away.
        if (
          options?.autoContinue &&
          stage === "COLLECTING" &&
          !requestedLocation &&
          chosenSite?.location
        ) {
          const city = chosenSite.location.split(",")[0]?.trim();
          if (city) {
            await sendMessageOnSession(id, `Deliver to ${city}`);
          }
        }
      } catch {
        // Leave prior selection intact; Proceed remains disabled without a valid site.
      } finally {
        setSavingSiteId(null);
      }
    },
    [allSites, createNewSession, requestedLocation, sendMessageOnSession, sessionId, stage]
  );

  // Auto-select ONLY when a requested location is resolved AND exactly one active site matches.
  useEffect(() => {
    if (
      sessionId &&
      !sitesLoading &&
      requestedLocation &&
      matchingSites.length === 1 &&
      siteId !== matchingSites[0].id &&
      savingSiteId === null
    ) {
      void selectSite(matchingSites[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, sitesLoading, requestedLocation, matchingSites, siteId, savingSiteId]);

  const handleSelectOption = useCallback((itemKey: string, recommendationId: string) => {
    setSelectedByItem((prev) => ({ ...prev, [itemKey]: recommendationId }));
  }, []);

  const selectedRecommendations = useMemo(() => {
    return itemGroups
      .map((group) => {
        const recId = selectedByItem[group.itemKey];
        if (!recId) return null;
        const rec = group.recommendations.find((r) => r.id === recId) ?? null;
        return rec ? { group, rec } : null;
      })
      .filter(
        (entry): entry is { group: ItemGroupView; rec: StoredRecommendationView } => entry !== null
      );
  }, [itemGroups, selectedByItem]);

  const combinedTotal = useMemo(
    () =>
      selectedRecommendations.reduce((sum, entry) => sum + (entry.rec.estimatedLandedCost ?? 0), 0),
    [selectedRecommendations]
  );

  const anySelectedHasFreightGap = useMemo(
    () => selectedRecommendations.some((entry) => entry.rec.dataGaps.includes("freight")),
    [selectedRecommendations]
  );

  const canProceed =
    Boolean(sessionId) &&
    Boolean(siteId) &&
    !submitting &&
    selectedRecommendations.length > 0 &&
    selectedRecommendations.every((entry) => entry.rec.estimatedLandedCost !== null);

  async function proceed() {
    if (!canProceed || !sessionId || !siteId) return;

    setSubmitting(true);
    setError(null);

    const recommendationIds = selectedRecommendations.map((entry) => entry.rec.id);

    try {
      const result = await builderApiPost<{ message: string; supplierName?: string }>(
        `/sourcing/sessions/${sessionId}/confirm`,
        {
          recommendationId: recommendationIds[0],
          recommendationIds,
          siteId,
        }
      );
      const baseMessage =
        selectedRecommendations.length > 1
          ? `Enquiry submitted for ${selectedRecommendations.length} items${
              result.supplierName ? ` (${result.supplierName})` : ""
            }. You can track it under My Orders.`
          : result.supplierName
            ? `Enquiry submitted to ${result.supplierName}. You can track it under My Orders.`
            : result.message;

      setConfirmedMessage(
        prefill?.material || prefill?.siteId
          ? `${baseMessage} Your existing order is still active. If you no longer need it, you can cancel it from the order page, provided cancellation is available.`
          : baseMessage
      );
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : "I couldn't submit that request. Please try again."
      );
    } finally {
      setSubmitting(false);
    }
  }

  const requirementComplete = Boolean(
    requirement?.material && requirement?.quantity && requirement?.unit && requirement?.location
  );
  const siteLabel =
    siteId && siteName ? `${siteName}${siteLocation ? ` – ${siteLocation}` : ""}` : null;

  const quickReplies = useMemo(() => {
    if (confirmedMessage) return [];
    if (stage === "COLLECTING" && !requestedLocation) {
      const cities = Array.from(
        new Set(
          allSites
            .map((s) => s.location?.split(",")[0]?.trim())
            .filter((c): c is string => Boolean(c))
        )
      ).slice(0, 4);
      return cities.map((city) => ({ label: city, message: `Deliver to ${city}` }));
    }
    if (itemGroups.length > 0) {
      const chips: Array<{ label: string; message: string }> = [
        { label: "+ Add 12mm 500kg", message: "add 12mm 500kg" },
        { label: "All brands", message: "show all brands" },
      ];
      return chips;
    }
    return [];
  }, [allSites, confirmedMessage, itemGroups.length, requestedLocation, stage]);

  const replyPlaceholder = useMemo(() => {
    if (stage === "COLLECTING" && !requestedLocation) {
      return "Reply with delivery city or select a site above (e.g. Coimbatore)…";
    }
    if (stage === "COLLECTING" && !requirement?.quantity) {
      return "Reply with quantity and unit (e.g. 2 tonnes or 500kg)…";
    }
    if (itemGroups.length > 0) {
      return "Reply to add items (e.g. add 12mm 500kg), change qty, remove an item, or filter brand…";
    }
    return "Type your reply to continue…";
  }, [itemGroups.length, requestedLocation, requirement?.quantity, stage]);

  return (
    <div className="space-y-4 pb-24">
      {/* Top search bar — strictly for starting a NEW overall requirement search */}
      <section className="panel p-4">
        {!stage && (
          <>
            <div className="mb-1 flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-[color:var(--posh-fg)]" aria-hidden="true" />
              <h1 className="text-base font-semibold text-slate-900">
                What materials are you looking for?
              </h1>
            </div>
            <p className="mb-3 text-sm text-slate-500">
              Ask for one or multiple products at once — we&apos;ll guide site selection, show all
              brands, and prepare your enquiry in one conversation.
            </p>
          </>
        )}

        <form
          onSubmit={(event) => {
            event.preventDefault();
            void startNewSearchAndSend(topSearchInput);
          }}
          className="flex gap-2"
        >
          <input
            value={topSearchInput}
            onChange={(event) => setTopSearchInput(event.target.value)}
            placeholder={
              stage
                ? "Start a new search (e.g. 8mm 100kg and 10mm 500kg in Coimbatore)…"
                : "Try: i want 8mm steel 2 tonnes in coimbatore"
            }
            maxLength={1000}
            disabled={busy}
            className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-sm transition-colors focus:border-[color:var(--posh-primary)] focus:bg-[color:var(--posh-bg-card)] focus:outline-none focus:ring-2 focus:ring-[color:var(--posh-primary)] disabled:opacity-60"
            aria-label={stage ? "Start a new overall requirement search" : "Describe the materials you need"}
          />
          <button
            type="submit"
            disabled={busy || !topSearchInput.trim()}
            className="posh-btn-solid flex shrink-0 items-center gap-1.5 rounded-xl px-4 py-2.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
            {busy && !stage ? "Working…" : stage ? "New search" : "Search"}
          </button>
        </form>

        {!stage && (
          <div className="mt-3">
            <p className="mb-1.5 text-xs text-slate-400">Try an example:</p>
            <div className="flex flex-wrap gap-2">
              {EXAMPLES.map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() => void startNewSearchAndSend(example)}
                  disabled={busy}
                  className="rounded-full border border-slate-200 px-3 py-1 text-xs text-slate-600 transition-colors hover:border-[color:var(--posh-primary)] hover:text-[color:var(--posh-fg)] disabled:opacity-50"
                >
                  {example}
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      {error && (
        <p
          className="panel border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"
          role="alert"
        >
          {error}
        </p>
      )}

      {stage && (
        <>
          {/* Progress header + reset */}
          <div className="panel flex flex-wrap items-center justify-between gap-3 p-3.5">
            <SourcingProgressRail
              stage={stage}
              requirementComplete={requirementComplete}
              productCount={matches.length}
              supplierCount={supplierCount}
              optionCount={recommendations.length}
            />
            <button
              type="button"
              onClick={resetClientState}
              className="flex shrink-0 items-center gap-1.5 rounded-full border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:border-[color:var(--posh-olive)] hover:text-[color:var(--posh-olive)]"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Clear chat
            </button>
          </div>

          {/* Active parsed items strip — shows multi-item state at a glance */}
          {requirement && (requirement.items?.length || requirement.location) ? (
            <div className="flex flex-wrap items-center gap-2">
              {(requirement.items ?? []).map((item) => {
                const label =
                  [item.specification, item.material].filter(Boolean).join(" ") || "Item";
                const qty =
                  item.quantity !== null && item.unit
                    ? `${item.quantity.toLocaleString("en-IN", { maximumFractionDigits: 3 })} ${item.unit}`
                    : "qty needed";
                return (
                  <span
                    key={item.id}
                    className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-700 shadow-sm"
                  >
                    <span>
                      {label} · <strong className="text-slate-900">{qty}</strong>
                      {item.brand ? ` (${item.brand})` : ""}
                    </span>
                    {!confirmedMessage && (requirement.items?.length ?? 0) > 1 && item.specification ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void sendFollowUp(`remove ${item.specification}`)}
                        className="rounded-full p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                        aria-label={`Remove ${label}`}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    ) : null}
                  </span>
                );
              })}
              {requirement.location ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-800">
                  <MapPin className="h-3 w-3" aria-hidden="true" />
                  {requirement.location}
                </span>
              ) : null}
            </div>
          ) : null}

          {/* Interactive conversation thread */}
          <div className="panel space-y-3 p-4">
            {conversation.map((turn, idx) => (
              <div
                key={`${turn.at}-${idx}`}
                className={`flex ${turn.role === "user" ? "justify-end" : "justify-start"}`}
              >
                <div
                  className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm whitespace-pre-line ${
                    turn.role === "user"
                      ? "bg-[color:var(--posh-primary)] text-[color:var(--posh-primary-fg)]"
                      : "border border-slate-200 bg-slate-50 text-slate-800"
                  }`}
                >
                  {turn.content}
                </div>
              </div>
            ))}
            {busy && (
              <div className="flex justify-start">
                <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-500">
                  Searching products and comparing all brands…
                </div>
              </div>
            )}
            <div ref={chatEndRef} />
          </div>

          {confirmedMessage && (
            <div className="panel space-y-3 border-emerald-200 bg-emerald-50 p-4">
              <p className="text-sm font-medium text-emerald-900">{confirmedMessage}</p>
              <button
                type="button"
                onClick={resetClientState}
                className="posh-btn-solid flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-sm font-medium"
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                Start a new sourcing request
              </button>
            </div>
          )}

          {/* Step 1 — Inline site selection */}
          {!confirmedMessage && (
            <SiteStep
              loading={sitesLoading}
              requestedLocation={requestedLocation}
              matchingSites={matchingSites}
              allSites={allSites}
              selectedSiteId={siteId}
              siteSelectionReason={siteSelectionReason}
              savingSiteId={savingSiteId}
              showOverride={showSiteOverride}
              onToggleOverride={() => setShowSiteOverride((v) => !v)}
              onSelect={(id) => void selectSite(id, { autoContinue: true })}
            />
          )}

          {/* Step 2 — All-brand selectable options per requested item */}
          {!confirmedMessage &&
            itemGroups.map((group, idx) => (
              <SourcingItemOptionsCard
                key={group.itemKey}
                group={group}
                itemIndex={idx}
                totalItems={itemGroups.length}
                selectedId={selectedByItem[group.itemKey] ?? null}
                onSelect={handleSelectOption}
                disabled={submitting || busy}
              />
            ))}

          {/* Step 3 — Combined Order Review & Explicit Approval */}
          {!confirmedMessage && selectedRecommendations.length > 0 && (
            <section className="panel space-y-3 border-[color:var(--posh-primary)] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900">
                  Order Summary ({selectedRecommendations.length} of {itemGroups.length} item
                  {itemGroups.length === 1 ? "" : "s"} selected)
                </h3>
                <div className="text-right">
                  <div className="text-base font-bold text-slate-900">
                    {formatInr(combinedTotal)}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Est. total incl. GST{anySelectedHasFreightGap ? " · excl. freight" : ""}
                  </div>
                </div>
              </div>

              <div className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-slate-50/70">
                {selectedRecommendations.map(({ group, rec }) => (
                  <div
                    key={rec.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <span className="font-semibold text-slate-900">
                        {rec.productName || group.label}
                      </span>
                      <span className="ml-1.5 text-slate-500">
                        · {group.requestedQuantity} {group.requestedUnit}
                        {group.convertedNote ? ` (${group.convertedNote.split(" = ")[1]})` : ""}
                        {" · "}
                        {getSupplierDisplayName(rec.supplierName, rec.supplierId, rec.rank - 1)}
                      </span>
                    </div>
                    <span className="font-semibold text-slate-800">
                      {formatInr(rec.estimatedLandedCost)}
                    </span>
                  </div>
                ))}
              </div>

              <p className="text-xs text-slate-500">
                {siteLabel ? (
                  <>
                    Delivery site: <span className="font-semibold text-slate-700">{siteLabel}</span>
                  </>
                ) : (
                  "Select a delivery site above before proceeding."
                )}
              </p>

              {siteLabel && siteSelectionReason === "USER_OVERRIDE" && requestedLocation ? (
                <p className="rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs font-medium text-amber-800">
                  ⚠ The requirement mentions{" "}
                  <span className="font-semibold">{requestedLocation}</span>, but you selected{" "}
                  <span className="font-semibold">{siteLabel}</span>. Continue with this site?
                </p>
              ) : null}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void proceed()}
                  disabled={!canProceed}
                  className="posh-btn-solid rounded-xl px-5 py-2.5 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {submitting
                    ? "Submitting…"
                    : selectedRecommendations.length > 1
                      ? `Proceed with ${selectedRecommendations.length} items`
                      : "Proceed"}
                </button>
                <span className="text-xs text-slate-500">
                  Proceeding submits an enquiry only — no order or payment is made yet.
                </span>
              </div>
            </section>
          )}

          {/* Collapsible Market & Price Intelligence */}
          {decision && decision.priceIntelligence && (
            <section className="panel overflow-hidden">
              <button
                type="button"
                onClick={() => setShowMarketDetails((v) => !v)}
                className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <span>Market &amp; Price Intelligence</span>
                {showMarketDetails ? (
                  <ChevronUp className="h-4 w-4 text-slate-400" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-slate-400" />
                )}
              </button>
              {showMarketDetails && (
                <div className="space-y-4 border-t border-slate-100 p-4">
                  <PriceIntelligenceCard
                    priceIntelligence={decision.priceIntelligence}
                    trend={decision.trend}
                    confidence={decision.confidence}
                    timing={decision.timing}
                  />
                  <PriceHistoryChart
                    points={decision.priceIntelligence.historyPoints ?? []}
                    forecastPoints={decision.forecast?.hasEnoughData ? decision.forecast.points : []}
                    averagePrice={decision.priceIntelligence.averagePrice}
                    method={decision.forecast?.method ?? "Statistical trend projection"}
                  />
                  {decision.risks.length > 0 && (
                    <RiskPanel risks={decision.risks} dataGaps={decision.dataGaps} />
                  )}
                </div>
              )}
            </section>
          )}

          {/* Sticky bottom chat reply bar — never scroll back to top! */}
          {!confirmedMessage && (
            <div className="sticky bottom-3 z-30">
              <div className="panel space-y-2 border-slate-300 bg-white/95 p-3 shadow-lg backdrop-blur">
                {quickReplies.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {quickReplies.map((chip) => (
                      <button
                        key={chip.label}
                        type="button"
                        disabled={busy}
                        onClick={() => void sendFollowUp(chip.message)}
                        className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:border-[color:var(--posh-primary)] hover:text-[color:var(--posh-fg)] disabled:opacity-50"
                      >
                        {chip.label}
                      </button>
                    ))}
                  </div>
                )}
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void sendFollowUp(replyInput);
                  }}
                  className="flex gap-2"
                >
                  <input
                    value={replyInput}
                    onChange={(event) => setReplyInput(event.target.value)}
                    placeholder={replyPlaceholder}
                    maxLength={1000}
                    disabled={busy}
                    className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm focus:border-[color:var(--posh-primary)] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[color:var(--posh-primary)] disabled:opacity-60"
                    aria-label="Reply in the sourcing chat"
                  />
                  <button
                    type="submit"
                    disabled={busy || !replyInput.trim()}
                    className="posh-btn-solid flex shrink-0 items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Send className="h-4 w-4" aria-hidden="true" />
                    Send
                  </button>
                </form>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
