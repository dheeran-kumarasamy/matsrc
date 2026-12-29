// packages/db/lib/supplier-rfq-received-notification.ts
//
// Shared, framework-agnostic implementation of the `supplier_quote_alert`
// WhatsApp notification (Meta WhatsApp Cloud API, Notification Engine
// pipeline) — fired when a supplier is actually assigned an RFQ/enquiry line
// item and is expected to submit a quotation.
//
// WHY THIS LIVES HERE (packages/db) RATHER THAN apps/api:
// Mirrors the exact existing pattern already established for
// `customer_order_status` (see customer-order-status-notification.ts in this
// same folder): the real RFQ-dispatch-to-supplier call sites live in BOTH a
// NestJS deployable (apps/api) and two separate Next.js deployables
// (apps/web — cart/checkout + Quick Material Request + AI Sourcing
// Assistant confirm; apps/supplier — the candidate-promotion decline
// cascade), neither of which can inject apps/api's NestJS
// `NotificationEngineService`. Rather than inventing a second/competing
// WhatsApp architecture for those two apps, this module is the ONE place
// the full
//   NotificationEventPolicy -> NotificationEvent -> WhatsAppMessageLog -> Meta
// pipeline is implemented for this event, operating directly against the
// same Prisma tables the NestJS Notification Engine already uses — exactly
// like `notifyCustomerOrderStatusChanged` above. apps/api gets its own thin
// NestJS wrapper (see
// apps/api/src/notification-engine/whatsapp/supplier-rfq-received-notification.service.ts)
// that routes through `NotificationEngineService.dispatch()` instead, but
// both implementations enforce identical policy/dedupe/template semantics
// against the same NotificationEventPolicy row (eventType
// SUPPLIER_RFQ_RECEIVED, templateName "supplier_quote_alert", Meta Template
// ID 2046949149261282 — see packages/db/scripts/seed-notification-templates.js).
//
// RFQ source entity / trigger (repository audit): the real, in-production
// "RFQ dispatched to supplier" business event is an `OrderItem` being
// assigned an active `supplierId` — NOT `QuickRequest` creation (no
// builder-facing UI creates QuickRequest rows; see the doc comments on
// `RfqsService.findAll` / `getSupplierRfqs` in apps/supplier/lib/supplier-data.ts).
// An OrderItem's `supplierId` becomes "active" at two distinct points, both
// of which must fire this notification (each is a genuinely new, supplier-
// specific "you must now quote this" event):
//   1. Order/OrderItem creation (apps/web/lib/order-checkout.ts
//      createOrdersFromCart, and apps/api's BuilderOrdersService.create) —
//      the newly-created item's `supplierId` (rank-0 candidate) is assigned
//      for the first time.
//   2. Candidate-promotion after a decline (apps/supplier/lib/supplier-data.ts
//      declineOrderForSupplier, and apps/api's OrdersService.declineForSupplier)
//      — the next-ranked PENDING OrderItemSupplierCandidate is promoted to
//      become the item's new active `supplierId`.
// Both are represented identically here: the caller passes the `orderItemId`
// whose *current* `supplierId` has just become active — this function reads
// that supplierId fresh from the database, so it is always correct
// regardless of which of the two call sites triggered it.
//
// Template variable sources (spec §5 — no invented/reconstructed values):
//   {{1}} Material           = OrderItem.product.name (canonical product name)
//   {{2}} Quantity            = `${OrderItem.quantity} ${OrderItem.product.unit}`
//                               (identical format already used by
//                               RfqsService.findAll / getSupplierRfqs)
//   {{3}} Delivery location   = Order.deliveryAddress, falling back to the
//                               exact same fallback string already shown to
//                               suppliers for enquiry-sourced RFQ cards
//                               ("See order for delivery details" — see
//                               getSupplierRfqs in apps/supplier/lib/supplier-data.ts)
//   {{4}} Quote deadline      = Order.createdAt + QUOTE_DEADLINE_MINUTES
//                               minutes — the SAME env var and SAME
//                               "how long suppliers have to quote" concept
//                               already used by BestPriceSelectionService to
//                               decide when RFQ quote collection closes (see
//                               apps/api/src/supplier/rfqs/best-price-selection.service.ts).
//                               Falls back to the existing 24-hour RFQ
//                               response-window default already hardcoded in
//                               both getSupplierRfqs implementations
//                               (`createdAt + 24 * 60 * 60 * 1000`) when
//                               QUOTE_DEADLINE_MINUTES is unset/zero — never
//                               an invented new default.
//
// Buttons: one dynamic URL button ("Review RFQ"), CONFIRMED LIVE directly
// against the Graph API (GET /{WABA_ID}/message_templates?name=supplier_quote_alert,
// verified 2026-10-12), upgraded from the previous static QUICK_REPLY button
// once Meta approved the URL CTA. Approved FIXED prefix is
// `https://supplier.buildohub.in/orders/{{1}}` — NO query string is part of
// the approved configuration, so the dynamic `{{1}}` is simply the bare
// parent Order id (`orderItem.orderId`, never the OrderItem's own id) with
// no `?respond=` suffix. See `buildRfqButtonUrlSuffix`'s doc comment below
// for the full route-ownership verification.
//
// Deduplication (spec §9): dedupe key is
// `SUPPLIER_RFQ_RECEIVED:{orderItemId}:{supplierId}` — orderItemId+supplierId
// is already the exact canonical identifier for "this specific
// supplier/line-item assignment" (it is the real unique constraint on
// OrderItemSupplierCandidate: `@@unique([orderItemId, supplierId])`), so a
// retried/duplicate request against the SAME assignment is blocked by the
// existing NotificationEvent.dedupeKey unique constraint, while a genuinely
// NEW assignment (a different supplier promoted onto the same item after a
// decline) naturally gets a fresh dedupe key and a fresh notification.
//
// Never throws — every failure (DB error, Meta error, missing phone, policy
// suppression) is swallowed and logged via the optional `onLog` callback, so
// a WhatsApp failure can never roll back or block the RFQ/order mutation
// that triggered it. Callers MUST invoke this AFTER the OrderItem's
// `supplierId` mutation has already committed, never inside the same
// transaction.

import { resolveSitePincode } from "./supplier-display";
import { isSupplierApproved } from "./supplier-approval";

const EVENT_TYPE = "SUPPLIER_RFQ_RECEIVED";
const CHANNEL = "WHATSAPP";

/** Existing 24-hour RFQ response-window default — see doc comment above. */
const DEFAULT_QUOTE_DEADLINE_MS = 24 * 60 * 60 * 1000;

const NO_DELIVERY_LOCATION_FALLBACK = "See order for delivery details";

export type NotifySupplierRfqReceivedParams =
  | {
      /** Parent Order ID — consolidates all items assigned/candidate for each supplier into 1 alert. */
      orderId: string;
      /** Optional subset of OrderItem IDs (e.g. newly promoted items on decline). */
      orderItemIds?: string[];
      /** Optional filter restricting dispatch to specific SupplierProfile IDs. */
      supplierIds?: string[];
      /** Whether to fan out to PENDING item candidates in addition to item.supplierId (default: true). */
      includeCandidates?: boolean;
      /** Optional dedupe suffix (e.g. promotion batch hash) to re-notify an already-notified supplier. */
      dedupeSuffix?: string;
    }
  | {
      /** Legacy single-item trigger — resolves parent Order when available and consolidates per supplier. */
      orderItemId: string;
    };

export type SupplierRfqNotificationItem = {
  id: string;
  orderId?: string;
  supplierId?: string | null;
  quantity: number | string | { toString(): string };
  product?: { name?: string | null; unit?: string | null } | null;
  supplier?: { id?: string; user?: any } | null;
  candidates?: Array<{
    supplierId: string;
    status?: string | null;
    supplier?: { id?: string; user?: any } | null;
  }>;
};

/**
 * Minimal structural Prisma-client shape this module needs — mirrors the
 * identical `any`-returning-delegate pattern already used by
 * `NotificationEnginePrismaClient` in customer-order-status-notification.ts
 * (see that file's doc comment for why this is safe here).
 */
export type SupplierRfqReceivedPrismaClient = {
  order?: { findUnique: (args: any) => Promise<any> };
  orderItem: { findUnique: (args: any) => Promise<any> };
  notificationEventPolicy: { findUnique: (args: any) => Promise<any> };
  notificationGlobalSettings: { findUnique: (args: any) => Promise<any> };
  notificationPreference: { findUnique: (args: any) => Promise<any> };
  notificationEvent: {
    findUnique: (args: any) => Promise<any>;
    create: (args: any) => Promise<any>;
    update: (args: any) => Promise<any>;
  };
  whatsAppMessageLog: {
    create: (args: any) => Promise<any>;
    update: (args: any) => Promise<any>;
  };
};

/** live | dry-run | off — mirrors WhatsAppEngineConfigService.getMode()'s contract exactly. */
export type SupplierRfqReceivedWhatsAppMode = "live" | "dry-run" | "off";

/**
 * Reads NOTIFICATION_ENGINE_WHATSAPP_MODE — the SAME env var name already
 * used by apps/api's WhatsAppEngineConfigService.getMode() and by
 * `getCustomerOrderStatusWhatsAppMode()` above. Never a second/renamed env
 * var.
 */
export function getSupplierRfqReceivedWhatsAppMode(): SupplierRfqReceivedWhatsAppMode {
  // Preview deployments must NEVER send live WhatsApp messages
  if (process.env.VERCEL_ENV === "preview") {
    return "dry-run";
  }
  const raw = (process.env.NOTIFICATION_ENGINE_WHATSAPP_MODE || "dry-run").toLowerCase();
  if (raw === "live" || raw === "off") return raw;
  return "dry-run";
}

function getPhoneNumberId(): string | undefined {
  return process.env.WHATSAPP_PHONE_NUMBER_ID;
}

function getAccessToken(): string | undefined {
  return process.env.WHATSAPP_ACCESS_TOKEN;
}

function getTemplateLanguage(): string {
  return process.env.WHATSAPP_TEMPLATE_LANGUAGE || process.env.WHATSAPP_TEMPLATE_LANGUAGE_CODE || "en_US";
}

function getGraphApiVersion(): string {
  return process.env.WHATSAPP_GRAPH_API_VERSION || "v20.0";
}

function getEndpoint(): string {
  return `https://graph.facebook.com/${getGraphApiVersion()}/${getPhoneNumberId()}/messages`;
}

type MetaGraphErrorBody = {
  error?: { message?: string; code?: number; error_subcode?: number };
};

function maskPhone(phone: string): string {
  if (phone.length <= 4) return "***";
  return `${phone.slice(0, 4)}***${phone.slice(-2)}`;
}

function formatMetaError(status: number, body: MetaGraphErrorBody): string {
  const err = body.error;
  if (!err) return `Meta Cloud API error (HTTP ${status})`;
  return `Meta Cloud API error (HTTP ${status}, code=${err.code ?? "n/a"}, subcode=${err.error_subcode ?? "n/a"}): ${err.message ?? "unknown"}`;
}

function fnv1aHexPair(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}

/** Builds a deterministic compact dedupe suffix for promoted line items on an order. */
export function buildRfqPromotionDedupeSuffix(orderItemIds: string[]): string {
  const sorted = [...new Set(orderItemIds.filter(Boolean))].sort();
  if (sorted.length === 0) return "promoted";
  return `promoted:${sorted.length}:${fnv1aHexPair(sorted.join(","))}`;
}

/**
 * Builds the canonical dedupe identity for a specific (order, supplier) RFQ
 * assignment, optionally qualified by a promotion batch suffix so a supplier
 * promoted onto additional items in the same order after a decline is
 * re-notified cleanly.
 */
export function buildSupplierRfqReceivedDedupeKey(
  orderOrItemId: string,
  supplierId: string,
  dedupeSuffix?: string
): string {
  const base = `${EVENT_TYPE}:${orderOrItemId}:${supplierId}`;
  const trimmedSuffix = dedupeSuffix?.trim();
  return trimmedSuffix ? `${base}:${trimmedSuffix}` : base;
}

/**
 * Formats the Meta-approved `supplier_quote_alert` template's `{{1}}` Material
 * and `{{2}}` Quantity body parameters for one or more line items belonging to
 * a supplier on an order. Ensures single-line values (Meta rejects newlines).
 */
export function formatSupplierRfqTemplateFields(
  items: Array<{ quantity: number | string | { toString(): string }; product?: { name?: string | null; unit?: string | null } | null }>
): { material: string; quantity: string } {
  if (items.length <= 1) {
    const first = items[0];
    const material = (first?.product?.name ?? "your requested material").replace(/\s+/g, " ").trim() || "your requested material";
    const unit = first?.product?.unit ? ` ${String(first.product.unit).replace(/\s+/g, " ").trim()}` : "";
    const quantity = first ? `${String(first.quantity)}${unit}` : "1 item";
    return { material, quantity };
  }

  const shownLabels = items.slice(0, 2).map((item) => {
    const name = (item.product?.name ?? "Item").replace(/\s+/g, " ").trim() || "Item";
    const unit = item.product?.unit ? ` ${String(item.product.unit).replace(/\s+/g, " ").trim()}` : "";
    return `${name} (${String(item.quantity)}${unit})`;
  });
  const remaining = items.length - shownLabels.length;
  const material = remaining > 0 ? `${shownLabels.join(", ")} +${remaining} more` : shownLabels.join(", ");
  const quantity = `${items.length} line items (see order link)`;
  return { material, quantity };
}

/**
 * Groups an Order's line items by each supplier that should receive an RFQ
 * WhatsApp notification (both assigned `item.supplier` and non-declined
 * `item.candidates`, unless `includeCandidates` is false). Each supplier gets
 * only the subset of line items they are assigned/candidate on, deduplicated
 * per item.
 */
export function collectOrderSupplierTargets<T extends SupplierRfqNotificationItem>(
  items: T[],
  options: {
    onlyOrderItemIds?: string[];
    onlySupplierIds?: string[];
    includeCandidates?: boolean;
  } = {}
): Map<string, { supplierId: string; user: any; items: T[] }> {
  const itemFilter = options.onlyOrderItemIds ? new Set(options.onlyOrderItemIds) : null;
  const supplierFilter = options.onlySupplierIds ? new Set(options.onlySupplierIds) : null;
  const includeCandidates = options.includeCandidates !== false;

  const grouped = new Map<string, { supplierId: string; user: any; items: T[]; seenItemIds: Set<string> }>();

  const attachItem = (supplierId: string | null | undefined, user: any, item: T) => {
    if (!supplierId || !user) return;
    if (user.kycStatus !== undefined && user.kycStatus !== null && !isSupplierApproved(user.kycStatus)) return;
    if (supplierFilter && !supplierFilter.has(supplierId)) return;
    let entry = grouped.get(supplierId);
    if (!entry) {
      entry = { supplierId, user, items: [], seenItemIds: new Set<string>() };
      grouped.set(supplierId, entry);
    }
    if (!entry.seenItemIds.has(item.id)) {
      entry.seenItemIds.add(item.id);
      entry.items.push(item);
    }
  };

  for (const item of items) {
    if (itemFilter && !itemFilter.has(item.id)) continue;
    attachItem(item.supplierId, item.supplier?.user, item);
    if (includeCandidates && Array.isArray(item.candidates)) {
      for (const candidate of item.candidates) {
        if (candidate.status === "DECLINED") continue;
        attachItem(candidate.supplierId, candidate.supplier?.user, item);
      }
    }
  }

  const result = new Map<string, { supplierId: string; user: any; items: T[] }>();
  for (const [supplierId, entry] of grouped.entries()) {
    result.set(supplierId, { supplierId: entry.supplierId, user: entry.user, items: entry.items });
  }
  return result;
}

/**
 * Resolves the quote deadline for an RFQ — reuses QUOTE_DEADLINE_MINUTES
 * (the same env var BestPriceSelectionService already uses to decide when
 * quote collection closes), falling back to the existing 24-hour RFQ
 * response-window default. Never invents a new default/calculation.
 */
export function resolveSupplierQuoteDeadline(orderCreatedAt: Date): Date {
  const parsed = Number(process.env.QUOTE_DEADLINE_MINUTES);
  const minutesMs = Number.isFinite(parsed) && parsed > 0 ? parsed * 60 * 1000 : DEFAULT_QUOTE_DEADLINE_MS;
  return new Date(orderCreatedAt.getTime() + minutesMs);
}

/** Matches the existing supplier-facing "dueBy" display format exactly (see RfqsService.findAll / getSupplierRfqs). */
export function formatSupplierQuoteDeadlineLabel(value: Date): string {
  return new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short" }).format(value);
}

/**
 * Dynamic suffix for the approved `supplier_quote_alert` Meta URL button
 * ("Review RFQ"). CONFIRMED LIVE directly against the Graph API (GET
 * /{WABA_ID}/message_templates?name=supplier_quote_alert, verified
 * 2026-10-12 — the button was upgraded from a static QUICK_REPLY to a URL
 * CTA; the body is unchanged). Approved fixed prefix is
 * `https://supplier.buildohub.in/orders/{{1}}` — NO query string/`respond`
 * parameter is part of the approved configuration (Meta URL buttons only
 * support a single trailing dynamic path segment, never a dynamic query
 * string). The destination page
 * (`apps/supplier/app/(supplier)/orders/[id]/page.tsx`) has no
 * `searchParams` prop at all and unconditionally renders the quotation form
 * whenever the underlying Order is still PLACED, so a `?respond=` suffix was
 * never required for this destination (that query param only applies to the
 * separate `/rfqs` page, which serves `QuickRequest` rows — an entity this
 * event does NOT fire for; see this file's top doc comment for the full
 * audit of the real OrderItem-based trigger).
 *
 * The dynamic `{{1}}` is the OrderItem's PARENT Order id (`orderItem.orderId`)
 * — never the OrderItem's own id, and never `Order.enquiryId` — because the
 * destination route `/orders/[id]` is keyed by Order.id (confirmed via
 * `getSupplierOrderDetail(orderId, email)`'s
 * `prisma.orderItem.findFirst({ where: { orderId, supplierId } })` lookup in
 * apps/supplier/lib/supplier-data.ts, and by `RfqCard.tsx`'s existing
 * `/orders/${rfq.id}` link, where `rfq.id` is already `item.orderId` for
 * this exact ENQUIRY-sourced card type). That page's
 * `getSupplierOrderDetail()` re-authenticates the session and re-scopes the
 * Prisma lookup to `supplierId: supplierProfile.id` — this button never
 * grants access to an order merely because its id appears in the URL, and
 * it only ever navigates to a read/quote-form page, never auto-submits a
 * quote. Mirrors apps/api's `SupplierRfqReceivedNotificationService`'s
 * identical helper byte-for-byte so both send paths produce the exact same
 * button payload.
 */
export function buildRfqButtonUrlSuffix(orderId: string): string {
  return orderId;
}

/**
 * Low-level Meta Cloud API template send — exactly 4 body parameters, no
 * header, plus an optional dynamic URL `button` component when
 * `buttonUrlSuffix` is supplied. The approved template's button was
 * originally a static "Review RFQ" QUICK_REPLY (rendered automatically by
 * WhatsApp from the template definition, no extra component needed) and has
 * since been re-approved by Meta as a dynamic "Review RFQ" URL button (fixed
 * prefix `https://supplier.buildohub.in/orders/{{1}}`) — see
 * `buildRfqButtonUrlSuffix`'s doc comment above. Mirrors apps/api's
 * WhatsappNotificationService.sendTemplateAlert / this package's other
 * *-notification.ts `sendTemplateViaMeta` byte-for-byte (same payload shape,
 * same WhatsAppMessageLog bookkeeping, same live/dry-run/off branching) so
 * every app produces identical audit-trail rows and identical Meta
 * payloads.
 */
async function sendTemplateViaMeta(
  prisma: SupplierRfqReceivedPrismaClient,
  phone: string,
  templateName: string,
  parameters: string[],
  log: (message: string) => void,
  buttonUrlSuffix?: string
): Promise<{ success: boolean; externalId?: string; error?: string }> {
  const mode = getSupplierRfqReceivedWhatsAppMode();

  const logRow = await prisma.whatsAppMessageLog.create({
    data: { phoneNumber: phone, templateName, direction: "outbound", status: "queued", parameters, mode },
  });

  if (mode === "off") {
    await prisma.whatsAppMessageLog.update({
      where: { id: logRow.id },
      data: { status: "failed", errorDetails: "DISABLED_BY_CHANNEL" },
    });
    return { success: false, error: "DISABLED_BY_CHANNEL" };
  }

  if (mode === "dry-run") {
    const mockMessageId = `mock-wa-${logRow.id}`;
    await prisma.whatsAppMessageLog.update({
      where: { id: logRow.id },
      data: { status: "sent", metaMessageId: mockMessageId },
    });
    log(`[dry-run] Simulated WhatsApp send template=${templateName} to=${maskPhone(phone)} mockMessageId=${mockMessageId}`);
    return { success: true, externalId: mockMessageId };
  }

  // mode === "live"
  try {
    const phoneNumberId = getPhoneNumberId();
    const accessToken = getAccessToken();
    if (!phoneNumberId || !accessToken) {
      const errorDetails = "WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_ACCESS_TOKEN not configured";
      await prisma.whatsAppMessageLog.update({ where: { id: logRow.id }, data: { status: "failed", errorDetails } });
      return { success: false, error: errorDetails };
    }

    // Dynamic URL button component — only added when a suffix is supplied
    // (the approved "Review RFQ" URL CTA). Mirrors apps/api's
    // WhatsappNotificationService.sendLive's identical button-component
    // shape byte-for-byte.
    const components = [
      ...(parameters.length > 0
        ? [{ type: "body", parameters: parameters.map((text) => ({ type: "text", text })) }]
        : []),
      ...(buttonUrlSuffix
        ? [{ type: "button", sub_type: "url", index: 0, parameters: [{ type: "text", text: buttonUrlSuffix }] }]
        : []),
    ];

    const payload = {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: phone,
      type: "template",
      template: {
        name: templateName,
        language: { code: getTemplateLanguage() },
        ...(components.length > 0 ? { components } : {}),
      },
    };

    const response = await fetch(getEndpoint(), {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (response.ok) {
      const body = (await response.json()) as { messages?: Array<{ id: string }> };
      const metaMessageId = body.messages?.[0]?.id;
      await prisma.whatsAppMessageLog.update({ where: { id: logRow.id }, data: { status: "sent", metaMessageId } });
      return { success: true, externalId: metaMessageId };
    }

    const errorBody = (await response.json().catch(() => ({}))) as MetaGraphErrorBody;
    const errorDetails = formatMetaError(response.status, errorBody);
    log(`[meta-whatsapp] Send to ${maskPhone(phone)} failed: ${errorDetails}`);
    await prisma.whatsAppMessageLog.update({ where: { id: logRow.id }, data: { status: "failed", errorDetails } });
    return { success: false, error: errorDetails };
  } catch (error) {
    const errorDetails = error instanceof Error ? error.message : "Unknown WhatsApp send error";
    log(`[meta-whatsapp] Network error sending to ${maskPhone(phone)}: ${errorDetails}`);
    await prisma.whatsAppMessageLog
      .update({ where: { id: logRow.id }, data: { status: "failed", errorDetails } })
      .catch(() => undefined);
    return { success: false, error: errorDetails };
  }
}

/**
 * Evaluates the existing NotificationPolicyService rules (event
 * enabled/channel enabled -> global WhatsApp kill-switch -> user opt-out ->
 * dedupe-key uniqueness) — identical semantics to apps/api's
 * NotificationPolicyService.evaluate(), reimplemented here
 * (framework-agnostic) against the SAME Prisma tables, exactly mirroring
 * `evaluatePolicy` in customer-order-status-notification.ts.
 */
async function evaluatePolicy(
  prisma: SupplierRfqReceivedPrismaClient,
  recipientId: string,
  dedupeKey: string
): Promise<{ allowed: true; templateName: string } | { allowed: false; reason: string }> {
  const policy = await prisma.notificationEventPolicy.findUnique({
    where: { eventType_channel: { eventType: EVENT_TYPE, channel: CHANNEL } },
  });

  if (!policy) {
    return { allowed: false, reason: "TEMPLATE_NOT_FOUND" };
  }
  if (!policy.enabled) {
    return { allowed: false, reason: "TEMPLATE_DISABLED" };
  }

  const global = await prisma.notificationGlobalSettings.findUnique({ where: { id: "global" } });
  if (global && !global.whatsappBusinessEnabled) {
    return { allowed: false, reason: "CHANNEL_DISABLED_GLOBALLY" };
  }

  const preference = await prisma.notificationPreference.findUnique({ where: { userId: recipientId } });
  if (preference && preference.whatsappEnabled === false) {
    return { allowed: false, reason: "USER_OPTED_OUT" };
  }

  const existing = await prisma.notificationEvent.findUnique({ where: { dedupeKey } });
  if (existing) {
    return { allowed: false, reason: "DUPLICATE_DEDUPE_KEY" };
  }

  return { allowed: true, templateName: policy.templateName };
}

/**
 * Notifies each supplier assigned to (or candidate on) an Order's RFQ line items
 * with a SINGLE consolidated `supplier_quote_alert` Meta WhatsApp template per
 * `(order, supplier)`, routed through the existing Notification Engine tables.
 *
 * Never throws — every failure is caught and logged via `onLog`.
 */
export async function notifySupplierRfqReceived(
  prisma: SupplierRfqReceivedPrismaClient,
  params: NotifySupplierRfqReceivedParams,
  onLog: (message: string) => void = () => undefined
): Promise<void> {
  const targetLabel = "orderId" in params ? `order=${params.orderId}` : `orderItem=${params.orderItemId}`;

  try {
    let orderRecord: any = null;
    let entityType: "Order" | "OrderItem" = "Order";
    let entityId = "";
    let dedupeTargetId = "";
    let dedupeSuffix: string | undefined;
    let targets: Map<string, { supplierId: string; user: any; items: SupplierRfqNotificationItem[] }>;

    if ("orderId" in params) {
      if (!prisma.order?.findUnique) {
        onLog(`SUPPLIER_RFQ_RECEIVED: prisma.order.findUnique unavailable for order=${params.orderId} — skipping notification`);
        return;
      }

      orderRecord = await prisma.order.findUnique({
        where: { id: params.orderId },
        include: {
          site: { select: { pincode: true } },
          items: {
            include: {
              product: true,
              supplier: { include: { user: true } },
              candidates: {
                include: {
                  supplier: { include: { user: true } },
                },
              },
            },
          },
        },
      });

      if (!orderRecord) {
        onLog(`SUPPLIER_RFQ_RECEIVED: order ${params.orderId} not found — skipping notification`);
        return;
      }

      entityType = "Order";
      entityId = orderRecord.id;
      dedupeTargetId = orderRecord.id;
      dedupeSuffix = params.dedupeSuffix;
      targets = collectOrderSupplierTargets(orderRecord.items ?? [], {
        onlyOrderItemIds: params.orderItemIds,
        onlySupplierIds: params.supplierIds,
        includeCandidates: params.includeCandidates,
      });
    } else {
      const orderItem = await prisma.orderItem.findUnique({
        where: { id: params.orderItemId },
        include: {
          product: true,
          order: { include: { site: { select: { pincode: true } } } },
          supplier: { include: { user: true } },
          candidates: {
            include: {
              supplier: { include: { user: true } },
            },
          },
        },
      });

      if (!orderItem) {
        onLog(`SUPPLIER_RFQ_RECEIVED: orderItem ${params.orderItemId} not found — skipping notification`);
        return;
      }

      if (orderItem.orderId && prisma.order?.findUnique) {
        const fullOrder = await prisma.order.findUnique({
          where: { id: orderItem.orderId },
          include: {
            site: { select: { pincode: true } },
            items: {
              include: {
                product: true,
                supplier: { include: { user: true } },
                candidates: {
                  include: {
                    supplier: { include: { user: true } },
                  },
                },
              },
            },
          },
        });
        if (fullOrder) {
          orderRecord = fullOrder;
          entityType = "Order";
          entityId = fullOrder.id;
          dedupeTargetId = fullOrder.id;
          targets = collectOrderSupplierTargets(fullOrder.items ?? []);
        } else {
          orderRecord = orderItem.order
            ? { ...orderItem.order, id: orderItem.orderId || orderItem.order.id }
            : { id: orderItem.orderId };
          entityType = "Order";
          entityId = orderItem.orderId;
          dedupeTargetId = orderItem.orderId;
          targets = collectOrderSupplierTargets([orderItem]);
        }
      } else {
        orderRecord = orderItem.order
          ? { ...orderItem.order, id: orderItem.orderId || orderItem.order.id }
          : { id: orderItem.orderId };
        entityType = "Order";
        entityId = orderItem.orderId;
        dedupeTargetId = orderItem.orderId || orderItem.id;
        targets = collectOrderSupplierTargets([orderItem]);
      }
    }

    if (targets.size === 0) {
      onLog(`SUPPLIER_RFQ_RECEIVED: no supplier/user found for ${targetLabel} — skipping notification`);
      return;
    }

    const orderIdForUrl = orderRecord?.id ?? entityId;
    const deliveryLocation =
      resolveSitePincode(orderRecord?.site, orderRecord?.deliveryAddress) ?? NO_DELIVERY_LOCATION_FALLBACK;
    const quoteDeadline = formatSupplierQuoteDeadlineLabel(
      resolveSupplierQuoteDeadline(orderRecord?.createdAt ?? new Date())
    );

    for (const target of targets.values()) {
      const supplierId = target.supplierId;
      const supplierUser = target.user;
      const phone = supplierUser.whatsappNumber?.trim() || supplierUser.phone?.trim() || null;
      const { material, quantity } = formatSupplierRfqTemplateFields(target.items);
      const orderItemIds = target.items.map((item) => item.id);

      const dedupeKey = buildSupplierRfqReceivedDedupeKey(dedupeTargetId, supplierId, dedupeSuffix);
      const decision = await evaluatePolicy(prisma, supplierUser.id, dedupeKey);

      const payload = {
        orderId: orderIdForUrl,
        orderItemIds,
        orderItemId: orderItemIds[0],
        itemCount: target.items.length,
        supplierId,
        material,
        quantity,
        deliveryLocation,
        quoteDeadline,
      };

      if (!decision.allowed) {
        await prisma.notificationEvent.create({
          data: {
            eventType: EVENT_TYPE,
            recipientId: supplierUser.id,
            recipientType: "supplier",
            entityType,
            entityId,
            channel: CHANNEL,
            payload,
            status: "suppressed",
            suppressReason: decision.reason,
          },
        });
        onLog(`SUPPLIER_RFQ_RECEIVED suppressed for ${targetLabel} supplier=${supplierId}: reason=${decision.reason}`);
        continue;
      }

      const event = await prisma.notificationEvent.create({
        data: {
          eventType: EVENT_TYPE,
          recipientId: supplierUser.id,
          recipientType: "supplier",
          entityType,
          entityId,
          channel: CHANNEL,
          dedupeKey,
          payload,
          status: "created",
        },
      });

      if (!phone) {
        await prisma.notificationEvent.update({ where: { id: event.id }, data: { status: "failed" } });
        onLog(`SUPPLIER_RFQ_RECEIVED: no phone/whatsappNumber on file for ${targetLabel}, supplier=${supplierId} — skipping send`);
        continue;
      }

      const sendResult = await sendTemplateViaMeta(
        prisma,
        phone,
        decision.templateName,
        [material, quantity, deliveryLocation, quoteDeadline],
        onLog,
        buildRfqButtonUrlSuffix(orderIdForUrl)
      );

      await prisma.notificationEvent.update({ where: { id: event.id }, data: { status: sendResult.success ? "sent" : "failed" } });

      if (!sendResult.success) {
        onLog(`SUPPLIER_RFQ_RECEIVED WhatsApp send failed for ${targetLabel} supplier=${supplierId}: ${sendResult.error ?? "unknown error"}`);
      }
    }
  } catch (error) {
    onLog(`SUPPLIER_RFQ_RECEIVED notification failed for ${targetLabel}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

