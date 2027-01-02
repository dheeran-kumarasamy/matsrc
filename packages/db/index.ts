// packages/db/index.ts
export { PrismaClient } from "@prisma/client";
export * from "@prisma/client";

// Consolidated Enquiry ID generation — central helper shared by every
// Order-creation call site (apps/web/lib/order-checkout.ts,
// apps/api/src/builder/orders/orders.service.ts,
// apps/api/src/aggregation/aggregation.service.ts). See
// packages/db/lib/enquiry-id.ts for full documentation.
export * from "./lib/enquiry-id";

// Invoice number generation — central helper shared by the Admin-only
// invoice generation service (apps/api/src/admin/invoices/invoices.service.ts).
// See packages/db/lib/invoice-number.ts for full documentation.
export * from "./lib/invoice-number";

// EQ/OD/IN business numbering — single source of truth for Enquiry/Order/
// Invoice identifiers (format: <TYPE>/<YYMM>/<SSSSS>). Supersedes the older
// enquiry-id.ts / invoice-number.ts generators above, which are kept only
// for reading back pre-migration IDs — see packages/db/lib/business-number.ts
// for full documentation.
export * from "./lib/business-number";

// OrderStatus -> customer-friendly display label — single source of truth
// for the Notification Engine's `customer_order_status` WhatsApp template
// (and any other backend code needing the same label). See
// packages/db/lib/order-status-labels.ts for full documentation.
export * from "./lib/order-status-labels";

// customer_order_status WhatsApp notification (Meta WhatsApp Cloud API via
// the Notification Engine tables) — the single shared, framework-agnostic
// implementation both apps/api (NestJS wrapper) and apps/supplier (direct)
// call so there is exactly one send path for this notification. See
// packages/db/lib/customer-order-status-notification.ts for full
// documentation.
export * from "./lib/customer-order-status-notification";

// supplier_quote_alert WhatsApp notification (SUPPLIER_RFQ_RECEIVED event,
// Meta WhatsApp Cloud API via the Notification Engine tables) — the single
// shared, framework-agnostic implementation apps/api (NestJS wrapper),
// apps/web (cart/checkout + Quick Material Request) and apps/supplier
// (candidate-promotion decline cascade) all call so there is exactly one
// send path for this notification. See
// packages/db/lib/supplier-rfq-received-notification.ts for full
// documentation.
export * from "./lib/supplier-rfq-received-notification";

// supplier_po_alert WhatsApp notification (SUPPLIER_PO_RECEIVED event, Meta
// WhatsApp Cloud API via the Notification Engine tables) — the single
// shared, framework-agnostic implementation apps/api (NestJS wrapper) and
// apps/web (builder PO approval route) call so there is exactly one send
// path for this notification. See
// packages/db/lib/supplier-po-received-notification.ts for full
// documentation.
export * from "./lib/supplier-po-received-notification";

// payment_required WhatsApp notification (PAYMENT_REQUIRED event, Meta
// WhatsApp Cloud API via the Notification Engine tables) — the single
// shared, framework-agnostic implementation apps/api (NestJS wrapper),
// apps/api's BestPriceSelectionService/supplier OrdersService, and
// apps/supplier (direct, supplier-portal "Confirm Enquiry" action) all call
// so there is exactly one send path for this notification. See
// packages/db/lib/payment-required-notification.ts for full documentation.
export * from "./lib/payment-required-notification";

// Shared OTP challenge lifecycle (generation/hashing/persistence/expiry/
// resend-cooldown/attempt-limiting/single-use) against the OtpChallenge
// Prisma model — used directly by apps/supplier's new LOGIN_OTP routes so
// there is exactly one OTP table/lifecycle definition shared with apps/web.
// See packages/db/lib/otp-challenge.ts for full documentation.
export * from "./lib/otp-challenge";
export * from "./lib/otp-centralized-client";

// Unified Account Identity — shared identity-resolution layer (AuthIdentity)
// used by every login method (WhatsApp OTP, Email OTP, Google) in both the
// Buyer (apps/web) and Supplier (apps/supplier) portals so a login method
// can never create a second account for an already-known person within the
// same portal. See packages/db/lib/identity-resolution.ts for full
// documentation and the identity audit this implements.
export * from "./lib/identity-resolution";

// buildohub_login_otp WhatsApp notification (LOGIN_OTP event, Meta WhatsApp
// Cloud API via the Notification Engine tables) — the single shared,
// framework-agnostic WhatsApp delivery used by the Buyer (apps/web) and
// Supplier (apps/supplier) portal "Send OTP on WhatsApp" login flow. NEVER
// generates/verifies OTPs — see packages/db/lib/login-otp-whatsapp-notification.ts
// for the full architectural boundary documentation.
export * from "./lib/login-otp-whatsapp-notification";

// Buildohub Advance Balance (Buyer Advance Payment & Advance Balance) —
// shared, framework-agnostic advance ledger helpers (row-lock, append
// ledger entry + cached balance update, lazy account creation,
// reconciliation). Used by both apps/web (buyer-facing advance/order-
// payment routes) and apps/api (admin advance-payment approval/rejection).
// See packages/db/lib/advance-ledger.ts for full documentation.
export * from "./lib/advance-ledger";

// Supplier RFQ Price Revision & GST-Inclusive Order Value — shared,
// framework-agnostic GST/line-total calculation used by both the
// NestJS RfqsService (apps/api) and the Next.js supplier portal
// (apps/supplier/lib/supplier-data.ts) so there is exactly one place this
// math is implemented. See packages/db/lib/gst-calculation.ts for full
// documentation.
export * from "./lib/gst-calculation";

// Supplier Invoice Upload / Admin Verification / Buyer Invoice Generation —
// shared, framework-agnostic reconciliation math (actual quantity/weight x
// agreed rate, rate-discrepancy flagging, invoice-level adjustment
// aggregation) used by apps/api's SupplierInvoicesService. See
// packages/db/lib/supplier-invoice-reconciliation.ts for full documentation.
export * from "./lib/supplier-invoice-reconciliation";

// Admin-Configurable Product Markup — shared, framework-agnostic markup
// resolution (PRODUCT -> CATEGORY -> GLOBAL precedence) and calculation
// (buyerUnitPrice = supplierUnitPrice * (1 + markupPercent / 100)) used by
// apps/api's admin markup module, the RFQ/best-price-selection pricing
// paths, and apps/web's checkout pipeline. See
// packages/db/lib/markup-calculation.ts for full documentation.
export * from "./lib/markup-calculation";

// Product-Level GST — shared, framework-agnostic GST (tax) rate resolution
// (PRODUCT -> CATEGORY -> GLOBAL precedence, STRICT "never a silent
// default" contract) used by apps/api's admin GST module (GstService). See
// packages/db/lib/gst-rate-resolution.ts for full documentation.
export * from "./lib/gst-rate-resolution";

// Product-Level GST / GST-Inclusive Buyer Payable / Advance Configuration —
// shared, framework-agnostic order/line payable calculation composing
// markup-calculation.ts and gst-rate-resolution.ts. See
// packages/db/lib/order-payable-calculation.ts for full documentation.
export * from "./lib/order-payable-calculation";

// Product-Level GST / GST-Inclusive Buyer Payable — shared, database-
// reading orchestration layer used by BOTH supplier-confirmation paths
// (apps/api's BestPriceSelectionService.selectAndFinalizeIfEligible and
// apps/supplier's updateSupplierOrderStatus) to freeze the GST-inclusive
// financial snapshot at the exact PLACED -> PROCESSING transition. See
// packages/db/lib/order-confirmation-snapshot.ts for full documentation.
export * from "./lib/order-confirmation-snapshot";

// Admin-Confirmed Freight / Buyer Final Confirmation / Payment-Gated
// Dispatch — shared, pure derivation of the buyer-facing confirmation
// state (NEVER persisted) and the authoritative final payable amount.
// See packages/db/lib/order-buyer-confirmation.ts for full documentation.
export * from "./lib/order-buyer-confirmation";

// Admin-Confirmed Freight / Buyer Final Confirmation / Payment-Gated
// Dispatch — the single, shared, database-reading PROCESSING -> DISPATCHED
// eligibility check used by BOTH apps/supplier's updateSupplierOrderStatus
// and apps/api's OrdersService.updateStatus. See
// packages/db/lib/order-dispatch-eligibility.ts for full documentation.
export * from "./lib/order-dispatch-eligibility";

// quote_received WhatsApp & In-App Notification (QUOTE_RECEIVED event) —
// shared, framework-agnostic implementation fired when a supplier submits an
// RFQ quotation. See packages/db/lib/quote-received-notification.ts for full
// documentation.
export * from "./lib/quote-received-notification";

// Shared Best-Price Selection & Enquiry Auto-Finalization — evaluates RFQ
// quotes, selects lowest valid quotes, resolves markup & GST snapshot,
// transitions Order to PROCESSING, and dispatches buyer notifications. See
// packages/db/lib/best-price-selection.ts for full documentation.
export * from "./lib/best-price-selection";

// Currency & Product Price Formatting — single source of truth for
// product prices (2 decimals if non-zero, ignored if 0) and totals/currency
// calculations (always 2 decimals). See packages/db/lib/currency-formatting.ts.
export * from "./lib/currency-formatting";

// Competing Supplier Closure & Generic Notification — marks competing candidate
// rows DECLINED, unselected quotes REJECTED, and notifies competing suppliers
// with a comprehensive generic reason when an order is accepted for processing.
export * from "./lib/competing-supplier-closure";

// OrderTracking.note sanitization — strips legacy single-item "(₹.../unit)"
// suffixes from quotation confirmation/switch notes across all portals.
export * from "./lib/order-tracking-note";

// Consolidated Supplier Ratings & Buyer Behavior Repository — shared aggregation
// across Buyer ratings, Admin supplier reviews, and Admin contractor reviews.
export * from "./lib/ratings-summary";

// Shared request/report-scoped supplier anonymizer ("Supplier 1", "Supplier 2", ...).
export * from "./lib/supplier-display";

// Admin intentional order cancellation (allowed at any stage, including post-PO).
export * from "./lib/admin-order-cancellation";

// Zero-dependency PKZIP builder for invoice bulk exports.
export * from "./lib/zip-archive";

// Shared date-range parsing and settlement filters for bulk invoice ZIP exports.
export * from "./lib/invoice-export-filters";

// Supplier quotation -> product listing & applicable tier price synchronization.
export * from "./lib/supplier-quote-listing-sync";

// Admin product-wise supplier rates report builder, masking, and CSV serializer.
export * from "./lib/supplier-rates-report";

// Admin order-margin report builder (excl. GST and incl. GST), masking, and CSV serializer.
export * from "./lib/order-margin-report";

// Service-to-service key verification & HS256 user identity assertion helpers.
export * from "./lib/service-auth";

// Short-lived, single-use DB-backed HMAC tokens for OTP-verified Credentials login.
export * from "./lib/otp-login-token";

// Deterministic PII masking & salted HMAC hashing for audit logs and message logs.
export * from "./lib/pii-masking";

// Cart-add sequence + category/product-family grouping for future orders, POs, invoices & PDFs.
export * from "./lib/line-item-order";

// Admin-approved vendor enforcement helpers (User.kycStatus === APPROVED).
export * from "./lib/supplier-approval";

// Supplier service area coverage, distance estimation, and ₹/km/MT freight helpers.
export * from "./lib/supplier-service-area";

import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as { prisma: PrismaClient };

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["query", "error", "warn"] : ["error"],
  });

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
