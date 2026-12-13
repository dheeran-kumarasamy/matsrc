# BuildOHub (`matsrc`) Security Remediation & Implementation Plan

> **Status:** Implementation Plan Only (no code, schema, or infrastructure changes applied yet)  
> **Scope:** Workstream 1 (Admin Portal & API Lockdown) and Workstream 2 (WhatsApp & Email OTP Abuse Prevention)  
> **Important Security Notice Found During Audit:**  
> - `.env.example:251` contains a non-placeholder 111-character literal string assigned to `ANTHROPIC_API_KEY` (value redacted). Treat as an exposed credential: **rotate immediately** and replace `.env.example:251` with `ANTHROPIC_API_KEY=""`.

---

## 1. Executive Summary

### Current Risk Posture
1. **Admin Portal & Cross-App Trust Exposure (Critical/High):**
   - `apps/admin` serves the same login UI without enforcing host restrictions (`*.vercel.app` hosts exist in Vercel domain config and are NOT blocked by app middleware), has **no MFA**, relies exclusively on email/password (`Credentials`), has **no edge access gateway (Cloudflare Access)**, uses NextAuth default cookies (`authjs.session-token`, `SameSite=Lax`, no `__Host-` prefix, no server-side revocation table), exposes direct `DATABASE_URL` access in 11 admin files, and lacks CSRF origin/token checks on custom mutating handlers.
   - `packages/db/lib/service-auth.ts:45-67` falls back to **shared** `INTERNAL_SERVICE_KEY` and `IDENTITY_ASSERTION_SECRET` across `web`, `supplier`, `admin`, and `api` (confirmed shared in Vercel env var keys; per-service secrets `ADMIN_SERVICE_SECRET` / `ADMIN_ASSERTION_SECRET` are absent). If either `web` or `supplier` is compromised, it can mint `iss: "matsrc-admin"`, `role: "ADMIN" | "SUPER_ADMIN"` assertions accepted by every `/api/admin/*` endpoint. Assertions also lack `jti` replay protection.
   - `RoleGuard` in `apps/api/src/auth/role.guard.ts:19-21` **returns `true`** when `@Roles(...)` is missing/empty, and there is no `APP_GUARD` in `apps/api/src/app.module.ts`.
   - `apps/web/app/api/auth/verify-mfa/route.ts:3-16` is an unauthenticated stub exempted by middleware (`apps/web/middleware.ts:9-14`) that returns `{ ok: true }` for **any** 6-digit string (`/^\d{6}$/`).

2. **OTP Cost Abuse, Enumeration & Verification Races (Critical/High):**
   - Across `api`, `matsrc-web`, `matsrc-supplier`, and `matsrc-admin` on Vercel, **no Redis env vars** (`REDIS_URL`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`) are configured in production; rate limiting silently falls back to per-instance in-memory `Map`s (`packages/db/lib/redis-rate-limit.js:189-214`).
   - All client IP checks trust spoofable leftmost `x-forwarded-for` headers and fail open when `ip` is `null` (`apps/web/lib/otp-service/rate-limit.ts:19-21`).
   - There is **no bot/CAPTCHA challenge**, **no country allowlist** (accepts any E.164 number worldwide -> SMS/WhatsApp pumping risk), **no global circuit breaker or daily spend cap**, and Next.js (`apps/web` & `apps/supplier`) calls Meta Graph API, SES SMTP, and Twilio directly rather than through a guarded central API.
   - Known/unknown accounts reveal existence via `whatsappTarget` `maskedTarget` (`apps/web/app/api/auth/send-otp/route.ts:111-125`, `apps/supplier/app/api/auth/send-otp/route.ts:92-102`) and distinct error codes; `verifyOtpChallenge` (`packages/db/lib/otp-challenge.ts:251-283`, `apps/web/lib/otp-service/challenge.ts:175-214`) has a TOCTOU race outside transactions; PO Approval OTP can be bypassed completely via `apps/api` (`POST /api/builder/purchase-orders/:id/approve` via `/api/proxy`).
   - Plaintext unmasked phone numbers and inbound message bodies are logged to stdout and persisted to `AuditLog` (`apps/api/src/whatsapp/whatsapp.controller.ts:196-198,214-216,240-246,278,288,296,348`, `whatsapp-auth.service.ts:116,118`, `mock-whatsapp-send.adapter.ts:17`).

### Target State
- **Admin Lockdown:** `admin.buildohub.in` sits behind Cloudflare Access (company Workspace SSO + MFA) + Vercel host lockdown (`404` on `*.vercel.app` / mismatched `Host`), mandatory per-admin MFA (WebAuthn/passkey + TOTP), restricted Workspace Google SSO + expiring invites, `__Host-` revocable sessions with step-up auth for high-risk actions, split RBAC roles + deny-by-default `APP_GUARD`, isolated `ADMIN_SERVICE_SECRET` / `ADMIN_ASSERTION_SECRET` with `jti` replay protection, append-only `AuditLog` recording every PII/KYC view & mutation, masked PII by default, nonce CSP, and no direct `DATABASE_URL` in `apps/admin`.
- **OTP Hardening:** Centralized OTP issuance/verification in `apps/api` backed by mandatory Upstash Redis (fail-closed in prod) + Cloudflare Turnstile + HMAC-SHA256 `OTP_PEPPER` + 5-min atomic single-use `OtpChallenge` + `+91` default country allowlist + cross-channel unified quotas + global 10-min circuit breaker + daily cap + response/timing parity + masked audit logging.

### Top 5 Immediate Actions
1. **Provision Upstash Redis + `OTP_PEPPER` + Turnstile + Meta/SES Spend Caps** and switch `redis-rate-limit` to fail-closed in production for auth/OTP endpoints.
2. **Isolate `ADMIN_SERVICE_SECRET` & `ADMIN_ASSERTION_SECRET`** cleanly between `admin` and `api` (plus `jti` replay protection & `APP_GUARD` deny-by-default in NestJS).
3. **Lock down `apps/admin` hostnames & edge gateway:** block `*.vercel.app` in `apps/admin/middleware.ts`, add `X-Robots-Tag: noindex`, configure Cloudflare Access in front of `admin.buildohub.in`, and tighten Vercel Deployment Protection.
4. **Remove dead `/api/auth/verify-mfa` (`MfaVerification.tsx`)** & close the `POST /api/proxy/builder/purchase-orders/:id/approve` OTP bypass + contact-verification soft-success (`{ ok: true }`) paths.
5. **Implement Admin MFA (WebAuthn/TOTP), `__Host-` revocable sessions, Step-Up Auth, split RBAC, append-only KYC-view auditing, and PII masking.**

---

## 2. Phase A Discovery Results (`A1`–`A6`)

### A1. `apps/admin` Full Audit

| Control Area | Current Implementation (`file:line`) | Gaps / Findings |
|---|---|---|
| **Middleware & Matcher** | `apps/admin/middleware.ts:1-42`, `apps/admin/lib/admin-middleware.ts:16-58` | Covers `/((?!_next/static\|_next/image\|favicon\.ico$).*)`. Strips `x-user-id`, `x-user-email`, `x-user-role`, `x-user-name` (`middleware.ts:26-30`). Exempts `/api/auth/*` (`admin-middleware.ts:20-22`), `/sign-in`, `/forbidden`. **No Host allowlist, no `*.vercel.app` block, no Origin check.** |
| **Auth Provider & MFA** | `apps/admin/auth.ts:25-74`, `apps/admin/auth.config.ts:10-47` | **Credentials-only** (email + password). **Zero MFA.** **No Google/OAuth SSO.** |
| **Session & Cookies** | `apps/admin/auth.config.ts:16-46`, `apps/admin/lib/admin-jwt.ts:3-4,43-114` | JWT strategy, `maxAge: 4h` (`14400s`), `updateAge: 5m`, DB role/menu refresh every `60s` (`ADMIN_ROLE_REFRESH_INTERVAL_MS`). **Uses Auth.js default cookie (`authjs.session-token` / `SameSite=Lax`), NOT `__Host-` / `SameSite=Strict`. Stateless JWT — cannot revoke active sessions server-side before `60s` refresh or `4h` expiry.** |
| **Password Hashing & Brute-Force Protection** | `apps/admin/lib/password.ts:1-23`, `apps/admin/auth.ts:36-43` | Uses Node `crypto.scrypt` (64B hash, 16B salt) + `timingSafeEqual`. Rate limit `admin:login:<email>` = 10 / 15m (`auth.ts:36-40`). **Email-keyed only (no per-IP rate limit)**; falls back to memory without Redis; **no breached-password check, no progressive backoff/account lockout, no new-device alert.** |
| **Sign-in, Register & Seeding** | `apps/admin/app/sign-in/page.tsx:1-84`, `register/page.tsx:1-15`, `api/admin/register/route.ts:1-32`, `lib/admin-register.ts:38-111`, `packages/db/scripts/create-admin-user.js:1-128` | `/api/admin/register` requires `SUPER_ADMIN` session and creates `ADMIN` users with `password.length >= 8`. **No expiring invite links** (admin sets password directly). `create-admin-user.js:88-89` contains a fallback `@test.com` email + default test password literal (blocks prod DB unless `ALLOW_PRODUCTION_DB_OPERATION=true`). `NEEDS MANUAL CHECK`: inspect existing production `User` rows where `role IN ('ADMIN','SUPER_ADMIN')` for stale/default accounts. |
| **Security Headers & `next.config.js`** | `apps/admin/next.config.js:1-50` | Sets `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, HSTS (`63072000s`), `Permissions-Policy`, CSP (`default-src 'self'`, `frame-ancestors 'none'`). `productionBrowserSourceMaps` defaults to `false`. **Uses `'unsafe-inline'` in `script-src` & `style-src` (no nonces); missing `X-Robots-Tag: noindex` and missing `Cache-Control: no-store` on HTML pages.** |
| **Vercel Config & Infra** | `apps/admin/vercel.json:1-6`, Vercel Project `prj_YjMePfMvUcYL5ivkcjKA9TJzs6CE` | `vercel.json` has only build/install commands (no headers/redirects). Vercel domains: `admin.buildohub.in`, `matsrc-admin.vercel.app`, `matsrc-admin-*.vercel.app`. Vercel `ssoProtection`: `all_except_custom_domains` (does not protect `admin.buildohub.in` at edge; **no Cloudflare Access / Trusted IPs / custom WAF configured**). |
| **Env Vars Used (`apps/admin`)** | `auth.config.ts:11`, `lib/admin-proxy.ts:4`, `lib/service-auth.ts:13,21`, `packages/db/lib/redis-rate-limit.js:25-40` | Direct: `NEXTAUTH_SECRET` / `AUTH_SECRET`, `BACKEND_API_URL`, `NODE_ENV`, `VERCEL_ENV`. Transitive: `DATABASE_URL`, `INTERNAL_SERVICE_KEY`, `IDENTITY_ASSERTION_SECRET`, `VERCEL_AUTOMATION_BYPASS_SECRET`, `REDIS_URL`/`UPSTASH_*`. **No `ADMIN_ALLOWED_HOSTS` / `ALLOWED_ORIGINS`.** Vercel still holds unused `NEXT_PUBLIC_API_URL`. |
| **Direct Prisma / RBAC in `apps/admin`** | `apps/admin/lib/rbac.ts:25-64`, `app/(admin)/layout.tsx:7-54`, 11 Prisma-using files | **All 33 `/api/admin/*` route handlers skip `requireMenu(...)`.** Pages `orders/page.tsx:22`, `orders/[orderId]/page.tsx:26`, `orders/[orderId]/invoice/page.tsx:126`, `reports/page.tsx:7` only call `requireAdminAccess()` instead of `requireMenu(...)`. **Direct `DATABASE_URL` used in `apps/admin`.** |

---

### A2. Admin API Surface

#### A2.1 NestJS Controllers (`apps/api/src/admin/**` & `apps/api/src/notification-engine/admin/**`)
**Global findings:**
- `apps/api/src/app.module.ts:54-113`: **No `APP_GUARD`** registered.
- `apps/api/src/auth/role.guard.ts:19-21`: Returns `true` when `@Roles` is empty/unset; returns `true` for `SUPER_ADMIN` (`lines 30-32`).
- `apps/api/src/main.ts:18-24` & `apps/api/api/index.ts:37-43`: Global `ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true })`.

| Controller (`file:line`) | Base Path | Class Guards & `@Roles` | Methods Missing `@Roles`/Auth or Weak Validation | KYC / PII Exposure | AuditLog Status |
|---|---|---|---|---|---|
| `AdminAggregationController` (`admin/aggregation/aggregation.controller.ts:10-38`) | `/api/admin/aggregation` | `ServiceAuthGuard, RoleGuard` / `@Roles("ADMIN")` | `GET pools` uses raw `@Query()` (no DTO) | Supplier business names | `POST override-close` logged; `GET pools` unlogged |
| `VendorsController` (`admin/vendors/vendors.controller.ts:10-34`) | `/api/admin/vendors` | `ServiceAuthGuard, RoleGuard` / `@Roles("ADMIN")` | — | **High KYC/PII**: `findOne` (`vendors.service.ts:64-73`) selects full `User` (incl. `email`, `phone`, `gstin`, `mfaSecret` if set) + `kycDocuments` URLs | **GAP:** `GET /` and `GET /:id` (views KYC docs & PII) NOT logged; `PATCH kyc` & `POST reviews` logged |
| `KycController` (`admin/kyc/kyc.controller.ts:9-27`) | `/api/admin/kyc` | `ServiceAuthGuard, RoleGuard` / `@Roles("ADMIN")` | — | **High KYC/PII**: `vendorEmail`, GST/Aadhaar/Trade/BIS doc URLs | **GAP:** `GET /` NOT logged; `PATCH /:documentId` logged |
| `PaymentsController` (`admin/payments/payments.controller.ts:16-62`) | `/api/admin/payments` | `ServiceAuthGuard, RoleGuard` / `@Roles("ADMIN")` | — | **High PII/Banking**: customer email/phone, raw UTR/bank proof screenshots | **GAP:** `GET pending`, `verified`, `:orderId`, `:orderId/screenshot` NOT logged; `approve`/`reject` logged |
| `AdvancePaymentsController` (`admin/advance-payments/advance-payments.controller.ts:16-81`) | `/api/admin/advance-payments` | `ServiceAuthGuard, RoleGuard` / `@Roles("ADMIN")` | — | **High PII/Banking**: buyer PII, screenshots, PDF receipts | **GAP:** All 4 `GET` routes (incl. `/screenshot`, `/receipt/pdf`) NOT logged; `approve`/`reject` logged |
| `GstController` (`admin/gst/gst.controller.ts:16-117`) | `/api/admin/gst` | `ServiceAuthGuard, RoleGuard` / `@Roles("ADMIN")` | — | None | All mutations (`PUT`/`DELETE`) logged |
| `AdminInvoicesController` (`admin/invoices/invoices.controller.ts:18-72`) | `/api/admin/orders/:orderId/invoice` | `ServiceAuthGuard, RoleGuard` / `@Roles("ADMIN")` | — | **High PII/Tax/Bank**: buyer/site GSTIN, address, phone, bank details | **GAP:** Invoice/PDF/challan views & downloads NOT logged; `POST` generation logged |
| `AdminInvoicesBulkController` (`admin/invoices/invoices.controller.ts:75-118`) | `/api/admin/invoices` | `ServiceAuthGuard, RoleGuard` / `@Roles("ADMIN")` | Raw query params (`bulk-export`) | **High Bulk PII/Tax ZIP** | **GAP:** Bulk preview & bulk ZIP export NOT logged |
| `SupplierRejectionsController` (`admin/supplier-rejections/supplier-rejections.controller.ts:7-30`) | `/api/admin/supplier-rejections` | `ServiceAuthGuard, RoleGuard` / `@Roles("ADMIN")` | — | Supplier/buyer names | Read-only from `AuditLog` |
| `SupplierInvoicesController` (`admin/supplier-invoices/supplier-invoices.controller.ts:20-107`) | `/api/admin/supplier-invoices` | `ServiceAuthGuard, RoleGuard` / `@Roles("ADMIN")` | — | Supplier invoices, buyer/site GSTIN, raw invoice files, bulk ZIP | **GAP:** `PATCH :id/review` mutation (`:87-90`) **NOT logged**; `GET :id/file` & `bulk-export` NOT logged; `reject`/`confirm`/`payments` logged |
| `CatalogController` (`admin/catalog/catalog.controller.ts:30-91`) | `/api/admin/catalog` | `ServiceAuthGuard, RoleGuard` / `@Roles("ADMIN")` | **FLAG (`:43, :57`):** `PUT order-splitting-config` & `PATCH products/:id` use inline TS types instead of `class-validator` DTOs -> bypasses `ValidationPipe` stripping | None | Mutations logged |
| **`PublicCatalogController`** (`admin/catalog/public-catalog.controller.ts:12-46`) | `/api/public/catalog` | **`@UseGuards(ApiThrottlerGuard)` ONLY (NO `ServiceAuthGuard`, NO `RoleGuard`, NO `@Roles`)** | Intentionally public read-only master catalog; lives inside `src/admin/catalog/` | None | None |
| `DisputesController` (`admin/disputes/disputes.controller.ts:9-37`) | `/api/admin/disputes` | `ServiceAuthGuard, RoleGuard` / `@Roles("ADMIN")` | — | Buyer `name`, `email` | `PATCH` logged; `GET` unlogged |
| `AdminRatingsController` (`admin/ratings/ratings.controller.ts:15-38`) | `/api/admin/ratings` | `ServiceAuthGuard, RoleGuard` / `@Roles("ADMIN")` | — | Delivery receipt download | **GAP:** `GET :orderId/receipt` download NOT logged |
| `AdminDashboardController` (`admin/dashboard/dashboard.controller.ts:7-16`) | `/api/admin/dashboard` | `ServiceAuthGuard, RoleGuard` / `@Roles("ADMIN")` | — | Counts only | None |
| `MarkupController` (`admin/markup/markup.controller.ts:14-80`) | `/api/admin/markup` | `ServiceAuthGuard, RoleGuard` / `@Roles("ADMIN")` | — | None | All mutations logged |
| `AuditController` (`admin/audit/audit.controller.ts:7-33`) | `/api/admin/audit` | `ServiceAuthGuard, RoleGuard` / `@Roles("ADMIN")` | — | May contain `actorId` & `metadata` PII | Read-only |
| `WhatsAppEscalationsController` (`admin/whatsapp-escalations/whatsapp-escalations.controller.ts:7-27`) | `/api/admin/whatsapp-escalations` | `ServiceAuthGuard, RoleGuard` / `@Roles("ADMIN")` | — | **PII:** unmasked `phone` & `lastMessage` | Read-only |
| `AdminRfqPdfController` (`admin/orders/rfq-pdf.controller.ts:15-32`) | `/api/admin/orders/:orderId/rfq` | `ServiceAuthGuard, RoleGuard` / `@Roles("ADMIN")` | — | Buyer `name`, `email`, `phone`, delivery address | **GAP:** `GET rfq` / `GET rfq/pdf` NOT logged |
| `AdminOrdersListController` (`admin/orders/admin-order-quotes.controller.ts:8-17`) | `/api/admin/orders` | `ServiceAuthGuard, RoleGuard` / `@Roles("ADMIN")` | — | Buyer `name`, `email`, `phone` | None |
| `AdminOrderQuotesController` (`admin/orders/admin-order-quotes.controller.ts:20-50`) | `/api/admin/orders/:orderId/quotes` | `ServiceAuthGuard, RoleGuard` / `@Roles("ADMIN")` | — | Buyer PII in `GET` | **GAP:** `POST review-batch` & `POST :quoteId/review` mutate quotes **WITHOUT `AuditLog`** |
| `BuyersController` (`admin/buyers/buyers.controller.ts:11-39`) | `/api/admin/buyers` | `ServiceAuthGuard, RoleGuard` / `@Roles(Role.ADMIN, Role.SUPER_ADMIN)` | — | **High PII/Tax/Credit:** GSTIN, phone, email, billing address, credit limit | **GAP:** `PATCH :id/credit-terms` (`:27-30`, `buyers.service.ts:241-261`) **mutates `paymentDueDays` WITHOUT `AuditLog`**; `GET` views unlogged; `POST reviews` logged |
| `AdminPricingController` (`admin/pricing/admin-pricing.controller.ts:32-350`) | `/api/admin/pricing` | `ServiceAuthGuard, RoleGuard` / `@Roles("ADMIN")` | — | None | **GAP:** `POST anomalies/:id/resolve`, `POST rollups/daily`, `POST rollups/monthly`, `POST endpoints/:id/ingest` omit `AuditLog` |
| `AdminReportsController` (`admin/reports/admin-reports.controller.ts:10-94`) | `/api/admin/reports` | `ServiceAuthGuard, RoleGuard` / `@Roles("ADMIN")` | Query params validated manually | **PII CSV/PDF export** unless `maskBuyer`/`maskSupplier` set | **GAP:** `GET export` NOT logged |
| `AdminNotificationsController` (`notification-engine/admin/admin-notifications.controller.ts:16-48`) | `/api/admin/notifications` | `ServiceAuthGuard, RoleGuard` / `@Roles("ADMIN")` | — | None | Writes `NotificationPolicyAudit`, not `AuditLog` |
| `AdminWhatsAppTestController` (`notification-engine/admin/admin-whatsapp-test.controller.ts:16-40`) | `/api/admin/whatsapp-alerts` | `ServiceAuthGuard, RoleGuard` / `@Roles("ADMIN")` | — | **PII:** `WhatsAppMessageLog.phoneNumber` | **GAP:** `POST test-alert` & `GET logs` omit `AuditLog` |

#### A2.2 Next.js Route Handlers (`apps/admin/app/api/**`) — 33 Files
All 32 non-`[...nextauth]` routes under `apps/admin/app/api/admin/**` enforce `auth()` (`ADMIN` or `SUPER_ADMIN`, with `register` & `access/[userId]` enforcing `SUPER_ADMIN`). Common systemic gaps across all 32 admin API handlers:
- **Zero menu-level authorization (`requireMenu`)** on all 32 API handlers (any `ADMIN` can call any allowlisted route).
- **Zero Zod/schema validation** across all 33 handlers; path params (`orderId`, `id`, `quoteId`, `status`) are interpolated directly into upstream URLs without `containsPathTraversal` or CUID/ID format checks on direct route handlers (only `proxy/[...slug]` calls `containsPathTraversal`, `apps/admin/lib/admin-proxy.ts:87`).
- **Unlogged Next.js direct DB mutations:** `POST /api/admin/register` (`api/admin/register/route.ts:7`), `PATCH /api/admin/access/[userId]` (`api/admin/access/[userId]/route.ts:6`), and `POST /api/admin/orders/[orderId]/confirm-delivery` (`api/admin/orders/[orderId]/confirm-delivery/route.ts:20`) mutate PostgreSQL directly **without writing `AuditLog`** (only `orders/[orderId]/cancel` writes `AuditLog`).

---

### A3. Cross-App Trust & Direct Database Access

| Aspect | Evidence (`file:line`) | Risk / Finding |
|---|---|---|
| **Service Assertion Signing & Expiry** | `packages/db/lib/service-auth.ts:129-189, 262-394`, `apps/api/src/auth/service-auth.guard.ts:11-31` | HS256 JWT (`exp = 300s`), constant-time key + signature verification (`timingSafeEqual`), `aud: "matsrc-api"`, checks `iss` (`matsrc-admin`, `matsrc-web`, `matsrc-supplier`) and `allowedRoles`. |
| **Replay Protection** | `packages/db/lib/service-auth.ts:171-181` | **NONE.** No `jti` or nonce; stateless check allows replay of captured headers up to 5 min (`exp`). |
| **Shared Secrets Across Apps (Cross-App Privilege Escalation)** | `packages/db/lib/service-auth.ts:45-67`, `apps/admin/lib/service-auth.ts:13-23`, Vercel envs (`api`, `matsrc-admin`, `matsrc-web`, `matsrc-supplier`) | **CRITICAL:** All 4 Vercel projects share `INTERNAL_SERVICE_KEY` and `IDENTITY_ASSERTION_SECRET`; per-service secrets (`ADMIN_SERVICE_SECRET`, `ADMIN_ASSERTION_SECRET`) are not set. Because `verifyServiceRequestHeaders("admin", ...)` falls back to `INTERNAL_SERVICE_KEY` + `IDENTITY_ASSERTION_SECRET` (`service-auth.ts:48-49`), **a compromise of `web` or `supplier` can forge `iss: "matsrc-admin", role: "ADMIN" | "SUPER_ADMIN"` headers accepted by every NestJS `/api/admin/*` controller.** |
| **`JWT_SECRET` / `JwtStrategy` Footprint** | `apps/api/src/auth/jwt.strategy.ts:7-34`, `apps/api/src/auth/auth.module.ts:25` | `JwtStrategy` exists in `AuthModule`; admin controllers use `ServiceAuthGuard`. |
| **Direct `DATABASE_URL` / Prisma Access** | `packages/db/prisma/schema.prisma:10`, `apps/admin` (11 files: `auth.ts:3,45`, `lib/admin-jwt.ts:85`, `lib/admin-register.ts:47`, `api/admin/access/[userId]/route.ts:1`, `api/admin/orders/[orderId]/cancel/route.ts:7`, `confirm-delivery/route.ts:3`, `access/page.tsx:1`, `orders/[orderId]/page.tsx:3`), `apps/web` (127 files), `apps/supplier` (42 files), `apps/api` (`prisma.service.ts:2`) | **All 4 Vercel apps hold full `DATABASE_URL` access.** Runtime least-privilege script (`packages/db/scripts/least-privilege-runtime-user.sql:20`) grants `SELECT, INSERT, UPDATE, DELETE` on ALL tables (including `AuditLog`) to `matsrc_runtime`. |
| **`AuditLog` Immutability** | `packages/db/prisma/schema.prisma:2892-2903`, `packages/db/lib/clear-transaction-data.js:72`, `scripts/reset-test-data.js:84` | Runtime app code never deletes/updates `AuditLog`, **but** `AuditLog` lacks `ipHash`, `userAgent`, `beforeState`/`afterState`, and lacks DB-level `REVOKE UPDATE, DELETE ON "AuditLog"`. |

---

### A4. `/api/auth/verify-mfa` & Middleware-Exempted Routes

| App & Route Pattern | Citation (`file:line`) | Purpose | Auth / Protections | Security Risk |
|---|---|---|---|---|
| `web`: `POST /api/auth/verify-mfa` | `apps/web/app/api/auth/verify-mfa/route.ts:1-17`, caller `apps/web/components/checkout/MfaVerification.tsx:6-28` | Legacy demo MFA check; sole caller `MfaVerification` is **orphaned/unused** across the codebase | **NO auth, NO DB challenge, NO rate limit.** Accepts **any** 6 digits (`000000`) -> `200 { ok: true }` | **High if ever wired; Low-Med dead surface now.** Safe to delete outright. |
| `web`: `/api/auth/*` exemption | `apps/web/middleware.ts:9-14` | Auth.js + `send-otp` + `verify-otp` + `verify-mfa` + `set-role` | Exempted **before** `X-User-*` header stripping (`lines 54-65`). `set-role/route.ts:12-57` uses `resolveUserCtx` (`auth()`) | **Medium:** `set-role` allows an authenticated `BUILDER` to POST `{"role":"SUPPLIER"}` (`lines 18-31`) and flip `User.role` in Postgres. |
| `web`: `/api/public/*` exemption | `apps/web/middleware.ts:11-13` | Reserved | No route files exist currently | **None currently.** |
| `web`: `/api/proxy/public/*` exemptions | `apps/web/middleware.ts:41`, `apps/web/app/api/proxy/public/**` | Catalog, listings dropdown, anchoring, `interest-event`, ratings summary, ticker | `X-User-*` stripped (`lines 60-65`). `POST .../interest-event/route.ts:23-86` has no IP rate limit or `sessionId` format limit | **Low-Med:** unauthenticated DB write flooding / social-proof skew on `interest-event`. |
| `web`: `/api/cron/cleanup-idempotency`, `/api/revalidate`, `/api/version` | `apps/web/app/api/cron/...`, `revalidate/...`, `version/...` | Maintenance cron, cache revalidation, version metadata | `cleanup-idempotency` uses `!== CRON_SECRET`; `revalidate` uses `timingSafeEqual`; `version` is unauthenticated | **Low** (`!==` timing leak on `CRON_SECRET`; `version` reveals git SHA). |
| `web`: `/advance` page | `apps/web/lib/route-guards.ts:8-28` | Buyer advance ledger page | Omitted from `PROTECTED_PREFIXES` (API still enforces 401) | **Low** (renders page shell when logged out). |
| `supplier`: `/api/auth/*` exemption | `apps/supplier/middleware.ts:9` | Auth.js, `clear-session`, `send-otp`, `verify-otp` | `send-otp` / `verify-otp` public; `send-otp` has IP rate limit (`x-forwarded-for`) | **Medium** (unauthenticated OTP abuse surface; see A5). |
| `supplier`: `/api/public/listings` & `[id]` | `apps/supplier/middleware.ts:9`, `apps/supplier/lib/supplier-data.ts:742-1083` | Public listings feed consumed by `apps/web` | **NO auth or service-auth check** | **Medium (Commercial Leak):** exposes `basePriceRaw`, `pricingTiersRaw`, `supplierId`, `stockRaw` publicly without authentication. |
| `admin`: `/api/auth/*`, `/sign-in`, `/forbidden` | `apps/admin/lib/admin-middleware.ts:20-22,29-34,51-53` | Admin login UI & NextAuth handlers | Strict default-deny on all other routes (`ADMIN`/`SUPER_ADMIN`); strips `x-user-*` headers | **Low** (for middleware exemption itself; `/sign-in` lacks Cloudflare Access & MFA). |

---

### A5. End-to-End OTP Map

| Component (`file:line`) | Purpose | Current Protections | Critical Gaps |
|---|---|---|---|
| `packages/db/prisma/schema.prisma:232-265` (`PendingContactVerification`), `:290-362` (`OtpChallenge`, `OtpPurpose`, `OtpChannel`, `OtpDeliveryStatus`) | Stores login OTP, PO OTP, `loginToken` hash, and profile verification OTP | Stores salted `scryptSync` `otpHash` + `otpSalt`; indexes on `(purpose, identifier)`, `(expiresAt)` | No `identifierHash` (stores plaintext PII in `identifier`), no DB partial unique index for active challenges, overloads `OtpChallenge` for `login-token`, **no automated expired-row cleanup cron**. |
| `packages/db/lib/otp-challenge.ts:1-284` | Shared OTP lifecycle (used by `apps/supplier`) | `crypto.randomInt`, `randomBytes(16)` salt, `scryptSync`, `timingSafeEqual`, 60s cooldown, 5 sends/15m, max 5 attempts | 1) **10-min TTL** (`L53`) despite 5-min doc/template claims (`L41-42`, `seed-notification-templates.js:100-107`).<br>2) **TOCTOU race** (`L164`, `L251-283`): reads & updates outside atomic conditional `updateMany` -> parallel verify bypasses `maxAttempts=5` / single-use.<br>3) No `OTP_PEPPER` HMAC.<br>4) Failed delivery still consumes challenge without rollback. |
| `packages/db/lib/otp-login-token.ts:1-195` | Single-use 60s HS256 token exchanged from `verify-otp` -> NextAuth | 60s TTL, `jti`, `constantTimeEqual`, atomic `updateMany` with `usedAt: null`, rejects placeholder secrets | Overloads `OtpChallenge` table; no cleanup job. |
| `packages/db/lib/login-otp-whatsapp-notification.ts:1-371` | Direct Meta Graph API v20.0 dispatch (`buildohub_login_otp`) | Masks phone in logs, redacts OTP in `WhatsAppMessageLog.parameters` (`["[REDACTED_OTP]"]`), dedupes per `challengeId`, preview dry-run | Called directly from Next.js (`web`/`supplier`) bypassing `apps/api`; persists plaintext phone in `WhatsAppMessageLog.phoneNumber:291`; no fetch `AbortController` timeout (`L345`). |
| `apps/web/lib/otp-service/*` (`challenge.ts`, `constants.ts`, `rate-limit.ts`, `delivery.ts`, `msg91-sms.provider.ts`) | Buyer OTP service (`LOGIN_OTP` & `PO_APPROVAL_OTP`) | Same `scrypt` + 60s cooldown + 5 sends/15m + Redis IP 20/15m + verify 10/5m | Duplicates `packages/db/lib/otp-challenge.ts` with identical TOCTOU race (`challenge.ts:175-214`); **`checkOtpSendRateLimit(null)` fails open** (`rate-limit.ts:19-21`); calls Meta & SES directly from Next.js. |
| `apps/web/app/api/auth/send-otp/route.ts:1-147` & `apps/supplier/app/api/auth/send-otp/route.ts:1-122` | Public WhatsApp & email login OTP endpoints | E.164 & email format check; `AuthIdentity` role scoping (`BUILDER` / `SUPPLIER`) | 1) Leftmost `x-forwarded-for` spoofing + null IP fail-open.<br>2) **Zero bot check (Turnstile/BotID).**<br>3) **Zero country allowlist** (international pumping risk).<br>4) **Enumeration leak**: `whatsappTarget = existingUser?.whatsappNumber || existingUser?.phone || identifier` returns `maskedTarget` (`+91 ******XXXX`); supplier coerces invalid channels to `"whatsapp"` (`:23`).<br>5) Separate IP/identifier caps with no 24h cap, no escalating cooldown, no global circuit breaker. |
| `apps/web/app/api/auth/verify-otp/route.ts:1-152` & `apps/supplier/app/api/auth/verify-otp/route.ts:1-134` | Public login OTP verification | `^\d{6}$`, verify rate limit (`10/5m` per identifier), issues single-use `loginToken` | 1) **No per-IP verify limit.**<br>2) **No bot check.**<br>3) Enumeration via status/body (`NOT_FOUND` vs `EXPIRED` vs `INVALID_OTP` remaining attempts vs `409 Conflict`).<br>4) Supplier rate-limit key lacks purpose scoping (`otp-service.ts:46`). |
| `apps/web/app/api/builder/purchase-orders/[id]/send-otp/route.ts:1-136` & `approve/route.ts:1-172` | PO approval OTP & signing | Ownership check, `PO_APPROVAL_OTP` scoped to `purchaseOrderId` | 1) Disabled by default (`isPoApprovalOtpRequired()`).<br>2) `getUserCtx` reads `X-User-*` headers instead of `resolveUserCtx` (`auth()`).<br>3) **CRITICAL BYPASS:** `apps/api/src/builder/purchase-orders/purchase-orders.controller.ts:52-62` (`POST builder/purchase-orders/:id/approve` reachable via `/api/proxy`) **skips OTP entirely**. |
| `apps/web/app/api/builder/profile/contact-verification/*` & `lib/contact-verification/*` (`service.ts`, `sms-sender.ts`, `email-sender.ts`, `rate-limit.ts`) | Logged-in `/profile` email & phone change OTP | `randomInt`, `scryptSync`, `timingSafeEqual`, atomic `user.update` + delete (`service.ts:286-291`) | 1) **Soft-success bypasses**: `sms-sender.ts:49-62` returns `{ ok: true }` when `SMS_OTP_ENABLED !== "true"` or preview; `email-sender.ts:60-76` returns `{ ok: true }` in preview or unconfigured SMTP.<br>2) **TOCTOU** (`service.ts:212-291`).<br>3) No IP rate limit, no country allowlist, trusts `getUserCtx`, calls Twilio/SES directly. |
| `apps/api/src/whatsapp/whatsapp-auth.service.ts:1-164` | Supplier WhatsApp bot auth stub | `resolveByVerifiedNumber` (`role: SUPPLIER`) | Currently unwired in `whatsapp-router.service.ts`, **but** contains insecure `Math.random()` OTP (`:86`), in-memory `Map` (`:34`), plaintext compare (`:133`), zero limits, and logs unmasked `unregisteredPhone` (`:116,118`). |

---

### A6. Rate Limiting, Infrastructure, IP Derivation & Logging

| Area | Current State (`file:line`) | Gaps |
|---|---|---|
| **NestJS Throttler** | `apps/api/src/app.module.ts:58-61`, `common/redis-throttler.storage.ts:1-45` | `RedisThrottlerStorage` uses `@matsrc/db/lib/redis-rate-limit` (`60/60s` default). **NOT an `APP_GUARD`** — only 4 controllers apply `ApiThrottlerGuard`. |
| **Redis Store Availability** | Vercel env vars across `api`, `matsrc-admin`, `matsrc-web`, `matsrc-supplier`; `packages/db/lib/redis-rate-limit.js:189-214, 258-273` | **CRITICAL:** Neither `REDIS_URL` nor `UPSTASH_REDIS_REST_*` is configured on any Vercel project today. Furthermore, `redis-rate-limit.js` **fails open to per-instance memory** on error and wipes the entire map on `size > 5000`. |
| **Client IP Derivation** | `redis-throttler.storage.ts:29-36`, `apps/web/app/api/auth/send-otp/route.ts:52-53`, `apps/supplier/app/api/auth/send-otp/route.ts:36-37`, `purchase-orders.controller.ts:59`, `apps/api/src/main.ts` / `api/index.ts` | Reads spoofable **first** item of `x-forwarded-for`; Express lacks `app.set("trust proxy", ...)`; never reads `x-vercel-forwarded-for`. |
| **Bot Protection & CSRF** | `apps/web`, `apps/supplier`, `apps/admin`, `apps/api` | **Zero** BotID/Turnstile/hCaptcha anywhere. Custom mutating Next.js routes have **no CSRF token / `Origin` check** (only Auth.js routes have CSRF). |
| **CORS & Headers** | `apps/api/src/common/cors.ts:1-104`, `apps/*/next.config.js` | Restricts browser origins in prod (`L3-14`) + `credentials: true` (`L93`); allows no-`Origin` server calls (`L82-85`). CSP allows `'unsafe-inline'`. |
| **Logging & PII Leaks** | Vercel Log Drains (`[]`); Sentry/OTEL (`none`); `whatsapp.controller.ts:196-198,214-216,240-246,278,288,296,348`, `whatsapp-auth.service.ts:116,118`, `whatsapp-router.service.ts:214`, `mock-whatsapp-send.adapter.ts:17`, `notification.service.ts:408`, Next `console.error(..., error)` | `whatsapp.controller.ts` logs unmasked recipient/sender phones & raw message bodies to stdout (`L196-198,214-216,288`) and persists unmasked phones/text to `AuditLog` (`L240-246,278,296,348`). `mock-whatsapp-send.adapter.ts:17` logs full template JSON (`-> ${to}: ${JSON.stringify(message)}`). Zero Vercel log drains configured. |

---

## 3. Workstream 1: Admin Portal & API Lockdown

### 1.1 Host Lockdown (`admin.buildohub.in` Only)
- **Current state:** `apps/admin` has no host checking (`apps/admin/middleware.ts:1-42`, `apps/admin/lib/admin-middleware.ts:16-58`) and no `X-Robots-Tag` or `Cache-Control` in `apps/admin/next.config.js:19-50`. Vercel exposes both `admin.buildohub.in` and `*.vercel.app` aliases on `prj_YjMePfMvUcYL5ivkcjKA9TJzs6CE` with `ssoProtection: "all_except_custom_domains"`.
- **Code changes:**
  1. In `apps/admin/lib/admin-middleware.ts` & `apps/admin/middleware.ts`: inspect normalized `host = (request.headers.get("x-forwarded-host") || request.headers.get("host") || "").split(":")[0].toLowerCase()`. Read `ADMIN_ALLOWED_HOSTS` (defaulting in production to `"admin.buildohub.in"`, plus `localhost`/`127.0.0.1` only when `NODE_ENV !== "production"` and `!VERCEL_ENV`). Reject any `.vercel.app` host or non-allowlisted `Host` with `new NextResponse("Not Found", { status: 404, headers: { "X-Robots-Tag": "noindex, nofollow, noarchive" } })` **before** `/api/auth` or `/sign-in` routing (zero redirects to `*.vercel.app`).
  2. In `apps/admin/next.config.js`: add `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet` to all routes (`/(.*)`); add `Cache-Control: no-store, no-cache, must-revalidate, private` and `Pragma: no-cache` on dynamic HTML/auth/API routes (excluding `/_next/static/(.*)`).
  3. **Canonical URLs (`NEXTAUTH_URL`):** Pin `NEXTAUTH_URL=https://admin.buildohub.in` and set `trustHost: false` (or explicit host validation) so Auth.js callbacks never redirect to a spoofed `*.vercel.app` host.
- **Manual/Infra changes:** Enable Vercel Deployment Protection (`Vercel Authentication: Standard Protection` -> covers all preview & `*.vercel.app` URLs) and review Vercel project domains so `*.vercel.app` traffic requires Vercel Team SSO (and app middleware still returns `404`).
- **Files affected:** `apps/admin/middleware.ts`, `apps/admin/lib/admin-middleware.ts`, `apps/admin/next.config.js`, `apps/admin/auth.config.ts`.
- **Risks:** Blocking preview deployments if testing on `*.vercel.app` URLs unless controlled by `ADMIN_ALLOW_PREVIEW_HOSTS=true` gated strictly on `VERCEL_ENV === "preview"`.
- **Tests:** Middleware unit tests verifying `admin.buildohub.in` passes, `matsrc-admin.vercel.app` / `evil.com` / empty `Host` / spoofed `x-forwarded-host` return `404` without `Location` header, and responses carry `X-Robots-Tag: noindex, nofollow, noarchive`.
- **Effort:** **S**

### 1.2 Edge Gateway, WAF & API Network Isolation (Mostly Manual + Supporting Code)
- **Current state:** `admin.buildohub.in` connects directly without Cloudflare Access; `api-gilt-mu.vercel.app` is publicly reachable (`ssoProtection: "all_except_custom_domains"` + `trustedIps: false` + `firewall: false`); `INTERNAL_SERVICE_KEY` and `IDENTITY_ASSERTION_SECRET` are shared across `web`, `supplier`, `admin`, and `api` (`packages/db/lib/service-auth.ts:45-67`).
- **Code changes (API Isolation & Anti-Replay):**
  1. Enforce **service-isolated credentials** in `packages/db/lib/service-auth.ts` (`getServiceKeySecret`, `getServiceAssertionSecret`): in production, **remove** fallback to shared `INTERNAL_SERVICE_KEY` / `IDENTITY_ASSERTION_SECRET` (or require explicit opt-in during staged rollout via `ALLOW_SHARED_SERVICE_SECRETS=false`), requiring dedicated `ADMIN_SERVICE_SECRET` + `ADMIN_ASSERTION_SECRET` (held ONLY by `matsrc-admin` and `api`), `WEB_SERVICE_SECRET` + `WEB_ASSERTION_SECRET`, and `SUPPLIER_SERVICE_SECRET` + `SUPPLIER_ASSERTION_SECRET`.
  2. Tighten assertion expiry from `300s` to `60s` (`packages/db/lib/service-auth.ts:168`), add mandatory unique `jti` (`randomUUID()`) + optional request binding (`method` + `path` claim), and reject replayed `jti`s on sensitive/admin calls using Redis `SETEX`/`SET NX PX 90000` inside `ServiceAuthGuard` (`apps/api/src/auth/service-auth.guard.ts`).
  3. Propagate `x-vercel-protection-bypass` using `VERCEL_AUTOMATION_BYPASS_SECRET` (verify `packages/db/lib/service-auth.ts:220` already attaches `x-vercel-protection-bypass`) so `api` can enable Vercel Deployment Protection (`All Deployments` or Vercel Firewall Trusted IPs / Cloudflare egress).
- **Manual/Infra steps:** Exact step-by-step Cloudflare Access + WAF + API isolation checklist in Section 7.2 (DNS proxy orange-cloud -> Cloudflare Zero Trust Access application on `admin.buildohub.in/*` requiring Google Workspace SSO `@buildohub.in` -> Cloudflare WAF rate limits on `/sign-in` & `/api/auth/*` -> Cloudflare Service Token / `Cf-Access-Jwt-Assertion` header verification in `apps/admin/middleware.ts` using `CLOUDFLARE_ACCESS_TEAM_DOMAIN` & `CLOUDFLARE_ACCESS_AUD` -> restrict `api` to custom/protected origin or Vercel Deployment Protection + Cloudflare Tunnel / Trusted IPs).
- **Verification procedure for API network restriction:** From external curl without `X-Service-Key` -> `401` (or `403` from Vercel Deployment Protection); from a forged `X-User-Assertion` signed with `WEB_ASSERTION_SECRET` targeting `/api/admin/*` -> `401 Invalid issuer/signature`; replay of same `jti` -> `401 Replay detected`.
- **Files affected:** `packages/db/lib/service-auth.ts`, `apps/api/src/auth/service-auth.guard.ts`, `apps/admin/lib/admin-middleware.ts`, `apps/admin/lib/service-auth.ts`.
- **Risks:** Rollout coordination — rotating per-service secrets requires setting `ADMIN_SERVICE_SECRET`/`ADMIN_ASSERTION_SECRET` in Vercel (`api` & `matsrc-admin`) **before** setting `ALLOW_SHARED_SERVICE_SECRETS=false`.
- **Tests:** Cross-app trust unit tests asserting `web`/`supplier` secrets fail `verifyServiceRequestHeaders("admin", ...)`, expired >60s fails, replayed `jti` fails, Cloudflare Access JWT missing/wrong `aud` fails when enabled.
- **Effort:** **M**

### 1.3 Admin Identity, Mandatory MFA, Google Workspace SSO & Account Cleanup
- **Current state:** Credentials-only login (`apps/admin/auth.ts:25-74`), `scrypt` password hash (`apps/admin/lib/password.ts:1-23`), no MFA, no Google SSO, no expiring invite tokens (`apps/admin/lib/admin-register.ts:71-95` lets `SUPER_ADMIN` set raw passwords), `create-admin-user.js:88-89` contains a `@test.com` fallback email and hardcoded default password.
- **Code changes:**
  1. **Invite-only provisioning (remove direct password assignment by Super Admin):**
     - Add Prisma model `AdminInvite` (`id`, `email`, `role`, `menus Json`, `tokenHash`, `invitedById`, `expiresAt` [24h], `acceptedAt`, `revokedAt`, `createdAt`) and refactor `POST /api/admin/register` -> `POST /api/admin/invites` (creating expiring single-use invite token sent via email, NO self-signup) + `/invite/accept` route where invitee sets password & immediately enrolls MFA (`ADMIN_MFA_REQUIRED`).
  2. **Mandatory MFA for all admins (WebAuthn/Passkeys + TOTP fallback, NEVER WhatsApp/SMS):**
     - Add Prisma models `AdminPasskey` (`credentialId @unique`, `publicKey`, `counter`, `transports`, `userId`) and TOTP secret encryption on `AdminCredential` (`totpSecretEncrypted` encrypted with AES-256-GCM using `ADMIN_MFA_ENCRYPTION_KEY`, `totpEnabledAt`, encrypted/hashed `recoveryCodes`).
     - Integrate `@simplewebauthn/server` + `@simplewebauthn/browser` (WebAuthn primary) and `otplib` / RFC-6238 TOTP (`otpauth://` QR enrollment + replay window protection tracking last verified TOTP time-step in Redis/DB).
     - Enforce MFA state in JWT + server-side session (`mfaVerifiedAt`): login without verified MFA sets `mfaPending: true` and restricts middleware access solely to `/mfa/setup` or `/mfa/verify` (API returns `403 MFA_REQUIRED`). Staged rollout flag `ADMIN_MFA_ENFORCEMENT=optional|grace|required` (e.g. 7-day grace banner, then mandatory).
  3. **Company Google Workspace SSO (`hd` + `email_verified`):**
     - Add `Google` provider in `apps/admin/auth.ts` (`allowDangerousEmailAccountLinking: false`) restricted in `signIn` callback to: `profile.email_verified === true`, `profile.hd === ALLOWED_DOMAIN` (e.g., `buildohub.in`), email ending in `@${ALLOWED_DOMAIN}`, AND pre-existing invited/active `User` row with `role IN ('ADMIN','SUPER_ADMIN')` (never auto-create unknown admin accounts!). Require MFA step after SSO as well unless Phishing-Resistant Hardware Token + Cloudflare Access hardware key assertion policy is active.
  4. **Login hardening:**
     - Add **per-IP + per-account** sliding-window + exponential lockout (`admin:login:ip:<ipHash>` 20/15m; `admin:login:acct:<emailHash>` progressive lockout after 5 failures -> 5m, 15m, 1h + alert + uniform error `"Invalid credentials"`).
     - Check password strength (`>= 14` chars) + **breached password check** using k-anonymity SHA-1 prefix API (`api.pwnedpasswords.com/range/<5hex>`, fail-soft on upstream outage with local common-password deny check) on invite acceptance and password reset.
     - **New-device/IP alert:** hash `(ip, userAgent)` / cookie device fingerprint; send email + `AuditLog` event (`ADMIN_NEW_DEVICE_LOGIN`) when unseen device signs in.
  5. **Break-glass & Cleanup:**
     - Remove hardcoded fallback `@test.com` email & default password from `packages/db/scripts/create-admin-user.js:88-89` (require explicit CLI flags or interactive prompt + strong password).
     - Design 2 dedicated break-glass `SUPER_ADMIN` accounts (e.g. `breakglass-1@buildohub.in`, offline 24+ char passphrase + dedicated FIDO2 YubiKey hardware token stored in physical safe/1Password vault, excluded from daily Ops usage, firing P0 email/Slack/WhatsApp pager alert on ANY sign-in attempt).
     - **Stale account audit & forced credential reset:** add `mustRotatePassword` / `passwordRotatedAt` on `AdminCredential` to force credential reset + MFA enrollment on all existing admin accounts during cutover.
- **Files affected:** `packages/db/prisma/schema.prisma`, `packages/db/scripts/create-admin-user.js`, `apps/admin/auth.ts`, `apps/admin/auth.config.ts`, `apps/admin/app/sign-in/page.tsx`, new `/mfa/*` & `/invite/accept` pages & APIs, `apps/admin/lib/password.ts`, `apps/admin/lib/admin-register.ts`.
- **Risks:** Admin lockout during cutover -> mitigated via `ADMIN_MFA_ENFORCEMENT=grace` first + pre-verified break-glass hardware keys before setting `required`.
- **Tests:** Non-company Google `hd` rejected, unverified email rejected, unknown `@buildohub.in` rejected (invite-only), expired/replayed invite rejected, breached password rejected, account lockout after 5 bad attempts, uniform error/status on unknown vs wrong password, login blocked from admin routes while `mfaPending: true`, TOTP replay rejected, WebAuthn challenge verification, break-glass triggers P0 audit/alert.
- **Effort:** **L**

### 1.4 Remove `/api/auth/verify-mfa` (`apps/web`)
- **Current state:** `apps/web/app/api/auth/verify-mfa/route.ts:3-16` accepts any 6-digit string with zero auth/DB/rate limit; its sole caller `apps/web/components/checkout/MfaVerification.tsx:16` is completely orphaned (never imported anywhere).
- **Proposed change:** **Delete both** `apps/web/app/api/auth/verify-mfa/route.ts` and `apps/web/components/checkout/MfaVerification.tsx` (and update comment in `apps/web/lib/contact-verification/otp.ts:16`).
  - *If any future buyer payment MFA flow is added later*, do NOT resurrect this endpoint; instead use the hardened `OtpChallenge` API in `apps/api` (server-issued 6-digit HMAC hash, 5-min expiry, single-use atomic `consumedAt`, max 5 attempts, per-user + per-IP Redis throttling, bound to payment/order ID + authenticated buyer `session.user.id`).
- **Breaking changes:** None (0 active callers).
- **Tests:** Verify `POST /api/auth/verify-mfa` returns `404` and add a check confirming no component references `/api/auth/verify-mfa`.
- **Effort:** **S**

### 1.5 Admin Session Hardening, CSRF & Origin Validation
- **Current state:** NextAuth JWT sessions (`maxAge: 4h`, `apps/admin/auth.config.ts:18`), default cookies (no `__Host-`, `SameSite=Lax`), stateless JWT cannot be immediately revoked on logout/role change (`60s` window in `admin-jwt.ts:4`), no CSRF token or `Origin` verification on custom `POST`/`PATCH`/`PUT`/`DELETE` admin Next handlers.
- **Code changes:**
  1. **Strict Cookie Attributes (`apps/admin/auth.config.ts`):** Configure NextAuth `cookies.sessionToken` & `csrfToken` with `__Host-buildohub.admin.session` (when HTTPS / prod; `__Secure-` fallback not needed without `Domain`), `httpOnly: true`, `secure: true` (in prod), `sameSite: "strict"`, `path: "/"`, and **omit `domain`** completely (host-locked!).
  2. **Server-Side Revocable Sessions (`AdminSession` Prisma model):** Store `sessionId`, `userId`, `tokenHash`, `ipHash`, `userAgentHash`, `mfaVerifiedAt`, `lastStepUpAt`, `lastActivityAt`, `expiresAt` (`8h` absolute), `idleTimeoutAt` (`20m` sliding), `revokedAt`. Verify `AdminSession` in middleware/server auth helpers (or via `apps/api` session validation endpoint / Redis hot cache + DB source of truth) so logout, role demotion, password change, or offboarding **immediately invalidates all active sessions (`revokedAt = now()`)**.
  3. **Session Rotation:** Mint a brand-new `sessionId` (and invalidate the prior `sessionId`) on login, MFA completion, step-up auth, and privilege/role change.
  4. **Origin & CSRF Protection:** In `apps/admin/middleware.ts` + server guard helper, enforce for all state-changing methods (`POST`, `PUT`, `PATCH`, `DELETE`, excluding `/api/auth/[...nextauth]` which uses Auth.js CSRF):
     - Exact `Origin` header check matching `https://admin.buildohub.in` (no `Referer` fallback, reject missing `Origin` unless explicitly non-browser signed request).
     - Double-submit signed CSRF header (`X-CSRF-Token` tied to `sessionId`) verified in constant time.
- **Files affected:** `packages/db/prisma/schema.prisma`, `apps/admin/auth.config.ts`, `apps/admin/auth.ts`, `apps/admin/lib/admin-jwt.ts`, `apps/admin/middleware.ts`, `apps/admin/lib/csrf.ts`, `apps/admin` client fetch wrappers.
- **Risks:** `SameSite=Strict` drops the session cookie if arriving via top-level navigation from an external link (e.g. email bookmark) -> redirect flow preserves UX cleanly if landing page re-prompts or Cloudflare Access bridges; mitigate OAuth callback compatibility by setting `sameSite: "lax"` ONLY on the short-lived PKCE/state cookies (`__Host-authjs.pkce.code_verifier`, `__Host-authjs.state`), keeping `__Host-` session cookie `SameSite=Strict`. Idle 20m timeout could interrupt long review forms -> surface clean session countdown / draft preservation.
- **Tests:** Cookie attribute assertions (`__Host-`, `HttpOnly`, `Secure`, `SameSite=Strict`, no `Domain`), idle >20m rejection, absolute >8h rejection, logout / role-change immediate session revocation test, cross-origin `POST` rejected (`403`), missing/invalid CSRF token rejected (`403`).
- **Effort:** **M**

### 1.6 Step-Up Authentication (5-Minute MFA Re-Verification)
- **Current state:** No step-up auth anywhere in `apps/admin` or `apps/api/src/admin`.
- **Code changes:**
  - Add `/api/admin/auth/step-up` (verifies fresh WebAuthn assertion or TOTP code against active `AdminSession`, updates `lastStepUpAt = now()`).
  - Include `stepUpVerifiedAt` inside `ServiceAuth` admin assertions (verified by a new `@RequireStepUp(300)` decorator + `StepUpGuard` in `apps/api`, AND verified in Next.js before sensitive actions).
  - Gate the following high-risk routes with `< 5 minute` step-up freshness:
    1. **KYC Approve/Reject:** `PATCH /api/admin/vendors/:id/kyc`, `PATCH /api/admin/kyc/:documentId`
    2. **Role / Invite / Access Changes:** `POST /api/admin/invites`, `PATCH /api/admin/access/:userId`, role changes, password/MFA reset
    3. **Data & Bulk Exports:** `GET /api/admin/invoices/bulk-export`, `GET /api/admin/supplier-invoices/bulk-export`, `GET /api/admin/reports/supplier-rates/export`
    4. **Payout / Markup / GST / Credit / Fee Edits:** `POST /api/admin/supplier-invoices/:id/payments`, `PUT/DELETE /api/admin/markup/*`, `PUT/DELETE /api/admin/gst/*`, `PATCH /api/admin/buyers/:id/credit-terms`, `PATCH /api/admin/advance-payments/:id/approve`
    5. **Deletions / Cancellations / Override Close:** `POST /api/admin/orders/:orderId/cancel`, `POST /api/admin/aggregation/pools/:id/override-close`, `DELETE /api/admin/catalog/:entity/:id`
    6. **Revealing Masked PII:** `POST /api/admin/pii/reveal` (click-to-reveal endpoint for PAN/GSTIN/Aadhaar/bank details/KYC doc signed URLs)
- **Files affected:** `apps/admin/lib/step-up.ts`, `apps/admin/components/admin/StepUpModal.tsx`, `apps/api/src/auth/step-up.guard.ts`, `packages/db/lib/service-auth.ts`, controllers listed above.
- **Risks:** Friction for Ops team doing rapid KYC/invoice approvals -> mitigate by preserving the 5-minute window across consecutive actions in the same category and showing an inline WebAuthn/TOTP modal without losing page state.
- **Tests:** Requests to gated endpoints with `stepUpVerifiedAt` missing or >300s old return `403 STEP_UP_REQUIRED`; fresh step-up succeeds; buyer/supplier assertions cannot carry step-up claims.
- **Effort:** **M**

### 1.7 Granular Authorization (Split Roles, Deny-by-Default, Four-Eyes, Audience/Role Binding)
- **Current state:**
  - `Role` enum (`packages/db/prisma/schema.prisma`) only has `BUILDER`, `SUPPLIER`, `ADMIN`, `SUPER_ADMIN` (plus `adminMenuPermissions` checked only in Next.js UI `rbac.ts`, **skipped in all 33 Next.js API routes and all 26 NestJS admin controllers**).
  - `apps/api/src/auth/role.guard.ts:19-21` **allows access** if `@Roles(...)` is missing/empty; no `APP_GUARD` in `app.module.ts`.
  - `PublicCatalogController` (`apps/api/src/admin/catalog/public-catalog.controller.ts`) sits inside `src/admin/catalog/` without auth; `CatalogController` (`catalog.controller.ts:43,57`) bypasses `ValidationPipe` via inline TS types.
- **Code changes:**
  1. **Multi-Role Split Admin Roles:** Keep `User.role` (`ADMIN | SUPER_ADMIN`) for portal isolation while introducing an explicit `AdminFunctionalRole` enum (`KYC_REVIEWER`, `SUPPORT`, `DISPUTE_MANAGER`, `FINANCE`, `OPS_MANAGER`, `SUPER_ADMIN`) and `AdminRoleAssignment` join table (`userId`, `role`, `grantedById`, `createdAt`; unique `(userId, role)`) alongside `AdminMenuPermission` so **one team member can hold multiple functional roles** (e.g., `FINANCE` + `KYC_REVIEWER`). Carry `adminRoles: AdminFunctionalRole[]` in `AdminSession`, Auth.js JWT, and `ServiceAuth` assertions. Map each NestJS admin controller/method AND Next.js menu (`rbac.ts`) to allowed functional roles (`FINANCE` + `SUPER_ADMIN` for payouts/GST/markup/invoices; `KYC_REVIEWER` + `SUPER_ADMIN` for KYC/vendor onboarding; `DISPUTE_MANAGER` + `SUPPORT` + `SUPER_ADMIN` for disputes/ratings; `SUPPORT` for read-only order lookup without exports).
  2. **Deny-by-default Guards:**
     - Register a composite global guard (`APP_GUARD`) or make `RoleGuard` **fail-closed (`throw ForbiddenException`)** whenever `@Roles(...)` is absent on non-public endpoints (add explicit `@Public()` decorator strictly to intentional unauthenticated endpoints like webhooks, health, and move `PublicCatalogController` out of `src/admin/` into `src/catalog/public-catalog.controller.ts`).
     - Enforce menu + multi-role check on all Next.js `/api/admin/**` routes via a single `requireAdminApiAccess({ roles, menu, stepUp })` wrapper (replacing inconsistent `auth()` / `requireAdmin()` helpers).
  3. **Automated Route Reflection Guard Test:** Add a Vitest/Nest test scanning `DiscoveryService` (`MetadataScanner`) over ALL registered NestJS controllers/handlers: **fails CI build** if any route under `admin/**` (or any controller not marked `@Public()`) lacks `@UseGuards(ServiceAuthGuard, RoleGuard)` and explicit non-empty `@Roles(...)`.
  4. **Four-Eyes (Two-Person) Approval:** Add `PendingAdminApproval` model for ultra-sensitive actions (`SUPER_ADMIN` role grants/revocations, global GST/markup edits, payouts above **`FOUR_EYES_PAYOUT_THRESHOLD_INR=1000000`** [₹10,00,000], bulk PII exports, order cancellation refunds). Creator (`requestedById`) cannot be the approver (`approvedById !== requestedById`), requires step-up auth on both sides, expires in 24h.
  5. **Audience & Role Binding:** Tighten `ServiceAuthGuard` + `packages/db/lib/service-auth.ts`: separate service secrets (`ADMIN_SERVICE_SECRET` != `WEB_SERVICE_SECRET`), validate `aud: "matsrc-api"` + `service: "admin"` + `iss: "matsrc-admin"`, and require `ADMIN_*` roles only accept tokens issued by `"admin"`. Also replace `CatalogController:43,57` inline body types with strict `class-validator` DTOs.
  6. **Fix `apps/web` `/api/auth/set-role` (`apps/web/app/api/auth/set-role/route.ts:18-31`):** Disallow self-promotion from `BUILDER` -> `SUPPLIER` on authenticated accounts (only allow initial onboarding if not already bound, or pin `CUSTOMER_PORTAL_ROLE = "BUILDER"` server-side too!).
- **Files affected:** `packages/db/prisma/schema.prisma`, `packages/db/lib/service-auth.ts`, `apps/api/src/auth/*`, `apps/api/src/app.module.ts`, all 25 admin controllers under `apps/api/src/admin/**` + `notification-engine/admin/**`, move `PublicCatalogController`, `apps/admin/lib/rbac.ts`, `apps/admin/app/(admin)/{orders,reports}/**`, all `apps/admin/app/api/admin/**`, new route-reflection spec.
- **Risks:** Breaking existing `ADMIN` users if roles are renamed before DB backfill -> mitigate by keeping `ADMIN` mapped temporarily behind a feature flag or backfilling every active admin user into their functional role prior to cutover.
- **Tests:** Route-reflection CI guard test covering 100% of controllers; wrong-role (`FINANCE` hitting `/api/admin/kyc`, `BUILDER`/`SUPPLIER` assertions hitting `/api/admin/*`) return `403`; self-approval in four-eyes returns `409`; `CatalogController` rejects unexpected fields.
- **Effort:** **L**

### 1.8 Append-Only Audit Log & PII Masking by Default
- **Current state:** `AuditLog` (`schema.prisma:2892-2903`) lacks `ipHash`, `userAgent`, `beforeState`/`afterState`; `least-privilege-runtime-user.sql` grants `DELETE`/`UPDATE` on `AuditLog`; PII/KYC reads & downloads (KYC docs, vendor detail, payment screenshots, advance receipts, bulk ZIPs, rate reports) and several mutations (admin register, access update, confirm-delivery, buyer credit-terms, quote review, supplier-invoice line review) write **no `AuditLog`**; `VendorsService.findOne` (`vendors.service.ts:64-73`) selects full `User` without field allowlist; admin pages display unmasked GSTIN/phone/email/KYC links directly.
- **Code changes:**
  1. **Append-only `AuditLog` schema + DB protection:**
     - Add columns to `AuditLog`: `beforeState Json?`, `afterState Json?`, `ipHash String?`, `userAgent String?`, `requestId String?`.
     - Add PostgreSQL migration (in rollout PR, NOT run during planning): revoke `UPDATE, DELETE, TRUNCATE` on `"AuditLog"` from runtime roles (`matsrc_runtime`) AND add a `BEFORE UPDATE OR DELETE` PostgreSQL trigger raising an exception (`RAISE EXCEPTION 'AuditLog is append-only'`) so not even accidental app bugs can mutate audit history.
  2. **Comprehensive Audit Coverage:**
     - Create centralized `AuditService` (`apps/api/src/admin/audit/audit.service.ts`) recording structured, PII-safe before/after diffs + hashed client IP + truncated user-agent.
     - Log **every**: admin login success/failure/lockout, MFA challenge/step-up, invite/register/role/menu change, **every KYC doc list/view & vendor detail view**, payment screenshot/PDF/receipt download, bulk ZIP/CSV/PDF report export, `PATCH buyer/credit-terms`, `POST quotes/review`, `PATCH supplier-invoices/:id/review`, `confirm-delivery`, and `POST test-alert`.
     - Explicit `select` projection in `VendorsService.findOne` (`vendors.service.ts:64-73`) so `passwordHash`, `mfaSecret`, etc. can never leak in responses.
  3. **PII Masking + Logged Click-to-Reveal:**
     - Default API DTO serializers mask PAN (`AB***1234F`), GSTIN (`29****1234Z1`), bank account (`XXXXXX1234`), phone (`******1234`), email (`a***@domain.com`), and replace raw S3 `kycDocuments.fileUrl` links with short-lived server-proxied preview URLs (`/api/admin/kyc/:docId/view`).
     - UI (`vendors/[id]`, `buyers/[id]`, `payments`, `orders`) renders a **"Reveal PII"** button that requires valid 5-min step-up auth (`POST /api/admin/pii/reveal`), logs `PII_REVEALED` with `targetId` & `field`, and returns full value only for that interaction.
- **Files affected:** `packages/db/prisma/schema.prisma`, `packages/db/scripts/least-privilege-runtime-user.sql`, `apps/api/src/admin/audit/*`, `vendors.service.ts`, `kyc.service.ts`, `buyers.service.ts`, `payments.service.ts`, `advance-payments.service.ts`, `invoices.service.ts`, `supplier-invoices.service.ts`, `admin-order-quotes.service.ts`, `admin-reports.service.ts`, `apps/admin/app/api/admin/{register,access/[userId],orders/[orderId]/confirm-delivery}/route.ts` (before migration to `apps/api`), admin UI detail components.
- **Risks:** High log volume from read auditing -> index `(createdAt)`, `(action, createdAt)`, `(actorId, createdAt)` and avoid storing raw binary blobs or unmasked secrets in `beforeState`/`afterState`.
- **Tests:** SQL/integration test proving runtime role cannot `UPDATE`/`DELETE` `AuditLog`; unit/e2e tests verifying KYC doc view, login failure, role change, bulk export, and click-to-reveal all insert `AuditLog` rows with `ipHash` and masked values by default.
- **Effort:** **L**

### 1.9 Admin App Hardening (Nonce CSP, Headers, Input Validation, Remove Direct `DATABASE_URL`)
- **Current state:** `apps/admin/next.config.js:22-35` uses `'unsafe-inline'` in CSP; lacks `Cache-Control: no-store` and `X-Robots-Tag`; 32 admin Next API routes lack Zod schemas and path-param validation; 11 `apps/admin` files use `prisma` directly via `DATABASE_URL`.
- **Code changes:**
  1. **Nonce-based CSP (`Content-Security-Policy-Report-Only` first -> enforce):**
     - Generate per-request cryptographic nonce (`crypto.randomUUID()` base64) in `apps/admin/middleware.ts`, forward via `x-nonce` header, configure `script-src 'self' 'nonce-<n>' 'strict-dynamic'` and `style-src 'self' 'nonce-<n>' https://fonts.googleapis.com`, remove `'unsafe-inline'` and `'unsafe-eval'` in prod, keep `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`, HSTS `max-age=63072000; includeSubDomains; preload`.
     - Add `/api/csp-report` collector endpoint and deploy with `Content-Security-Policy-Report-Only` header for 7 days (`ADMIN_CSP_MODE=report-only|enforce`) before flipping to enforcing.
  2. **Strict Schema Validation on All Admin Next Routes:**
     - Create shared `zod` validation helper + strict `id` regex (`^[a-zA-Z0-9_-]{4,64}$`) + `containsPathTraversal` applied uniformly to **all** dynamic params (`orderId`, `id`, `quoteId`, `userId`, `documentId`) and request JSON bodies across all routes in `apps/admin/app/api/admin/**` (plus query-param allowlists on `/reports/*`, `supplier-invoices`).
  3. **Remove Direct `DATABASE_URL` from `apps/admin`:**
     - Migrate `apps/admin`'s 6 Prisma consumers (`auth.ts` credentials lookup, `admin-jwt.ts` refresh, `admin-register.ts` / invites, `access/[userId]`, `orders/[orderId]/cancel`, `orders/[orderId]/confirm-delivery`, and `access` / `orders/[orderId]` server pages) to call dedicated, authenticated endpoints in `apps/api` (`POST /api/admin/internal-auth/verify`, `/sessions`, `/users`, `/access/:userId`, `/orders/:orderId/cancel`, `/confirm-delivery`).
     - Delete `DATABASE_URL` from `matsrc-admin` Vercel env vars once migrated (interim safety before full migration: use a restricted Postgres role limited solely to admin auth/menu/audit insert tables).
  4. **Confirm Production Source Maps & Route Hygiene:** Explicitly set `productionBrowserSourceMaps: false` in `apps/admin/next.config.js`; delete `NEXT_PUBLIC_API_URL` from `matsrc-admin` Vercel env; keep `/api/admin/proxy/[...slug]` strictly restricted to explicit allowlisted non-sensitive endpoints or retire in favor of typed route handlers.
- **Files affected:** `apps/admin/middleware.ts`, `apps/admin/next.config.js`, `apps/admin/app/layout.tsx`, `apps/admin/app/api/admin/**`, `apps/api/src/admin/**`, `apps/admin/auth.ts`, `apps/admin/lib/admin-jwt.ts`.
- **Risks:** Next.js inline runtime hydration scripts or Google Fonts / Tailwind styles failing CSP if nonces aren't passed to root `<Script>` / Next headers -> mitigated by `Content-Security-Policy-Report-Only` stage first.
- **Tests:** CSP header & nonce unit checks, path-traversal/malformed-ID `400` tests on direct admin routes, confirm `apps/admin` grep for `@matsrc/db` runtime `prisma.` returns zero imports after migration.
- **Effort:** **L**

### 1.10 Security Monitoring, Log Retention & Incident Runbook
- **Current state:** `list_drains` confirmed `0` Vercel log drains; no Sentry/OTEL; no automated security alerting on `AuditLog` spikes.
- **Code + Manual changes:**
  1. **Alert Rules (API background check + SIEM/Log Drain):** Monitor & emit high-severity alerts (email + dedicated ops Slack/PagerDuty/WhatsApp webhook) on:
     - `>= 10` failed admin logins in 5 min (or single account lockout)
     - Any break-glass account login / attempt (P0 instant alert)
     - Admin login from new country/device/ASN (`ADMIN_NEW_DEVICE_LOGIN`)
     - Any role/menu permission escalation or new admin invite
     - Bulk KYC views (`>= 15` docs / 5 min) or bulk invoice/rate export
     - Admin access outside configured IST business hours (e.g. 22:00–06:00 IST, configurable `ADMIN_OFF_HOURS_ALERT`)
  2. **Log Retention:** Configure external Vercel Log Drain (Axiom / Datadog / BetterStack — **MANUAL**) with 180-day minimum retention (aligned with CERT-In guidelines) and **never** emit plaintext PII/OTPs/cookies to logs.
  3. **Incident Runbook (in repo `docs/runbooks/admin-security-incident.md`):** Step-by-step commands/actions for: (a) global admin session revocation (`UPDATE "AdminSession" SET "revokedAt" = NOW()` + rotate `NEXTAUTH_SECRET`), (b) rotating `ADMIN_SERVICE_SECRET`, `ADMIN_ASSERTION_SECRET`, `JWT_SECRET`, Google OAuth client secret, and DB password, (c) disabling Cloudflare Access / emergency IP lock, (d) preserving `AuditLog` + log drain snapshots, and (e) **CERT-In mandatory 6-hour incident reporting workflow** (`incident@cert-in.org.in` / portal, evidence preservation checklist).
- **Effort:** **M**

---

## 4. Workstream 2: OTP Abuse Prevention (WhatsApp & Email)

### 2.A Secure Generation, Storage & Lifecycle
- **Current state:** `packages/db/lib/otp-challenge.ts:53-92` & duplicated `apps/web/lib/otp-service/challenge.ts:14-30` use `crypto.randomInt` + `scryptSync` with **10-minute TTL** (comments claim 5 min), no `OTP_PEPPER` HMAC, and duplicate logic across two files. `whatsapp-auth.service.ts:86` uses weak `Math.random()` and plaintext storage.
- **Code changes:**
  1. Consolidate OTP core cleanly into a single module in `apps/api/src/otp/` (plus shared schema/constants in `@matsrc/db`), deleting `whatsapp-auth.service.ts` stub `sendOtp`/`verifyOtp` and deduplicating `apps/web/lib/otp-service/challenge.ts` + `packages/db/lib/otp-challenge.ts`.
  2. Use `crypto.randomInt(0, 1_000_000).toString().padStart(6, "0")` for 6-digit codes.
  3. Store **HMAC-SHA256** keyed with `process.env.OTP_PEPPER`:
     `codeHash = createHmac("sha256", pepper).update("${purpose}:${channel}:${identifierHash}:${challengeId}:${otp}").digest("hex")`.
     Bind `OTP_PEPPER` (`>= 32` random bytes) with fail-closed startup guard (`assertOtpSecretsConfigured()` — refuses boot in production if missing or placeholder).
  4. Enforce **5-minute TTL** (`300_000ms`), single use (`consumedAt`), atomically marking any prior unconsumed active challenge for `(identifierHash, purpose)` as expired/superseded inside the creation `$transaction` (plus partial unique constraint where supported). Bind strictly to `identifierHash` + `purpose` + `channel`.
- **Files affected:** `packages/db/prisma/schema.prisma`, `packages/db/lib/otp-challenge.ts`, `apps/api/src/otp/*`, `apps/api/src/whatsapp/whatsapp-auth.service.ts`, `apps/web/lib/otp-service/*`, `apps/supplier/lib/otp-service.ts`.
- **Tests:** Unit tests verifying `OTP_PEPPER` missing throws in prod, 6-digit format, HMAC differs when `purpose`/`channel`/`identifierHash` differs, >5m challenge fails, second challenge invalidates first challenge atomically.
- **Effort:** **M**

### 2.B Verification Hardening & Constant-Time Lockout
- **Current state:** `verifyOtpChallenge` (`packages/db/lib/otp-challenge.ts:251-283` and `apps/web/lib/otp-service/challenge.ts:175-214`) checks `findActiveChallenge` then updates `attempts`/`usedAt` separately (TOCTOU race under concurrent verifies); `verify-otp` (`apps/web/app/api/auth/verify-otp/route.ts:55-58`) has **no IP verify rate limit**, returns `400` vs `401` vs remaining attempts count (enumeration), and `apps/supplier/lib/otp-service.ts:46` lacks purpose scoping in its verify limit key.
- **Code changes:**
  1. Atomic verification inside PostgreSQL `$transaction` / conditional `updateMany`:
     - On mismatch: `UPDATE OtpChallenge SET attempts = attempts + 1, consumedAt = CASE WHEN attempts + 1 >= 5 THEN NOW() ELSE NULL END WHERE id = $id AND consumedAt IS NULL AND expiresAt > NOW() AND attempts < 5`. When 5th failed attempt occurs -> burn challenge AND set Redis **15-minute identifier+purpose lockout** (`otp:lock:<purpose>:<identifierHash>`).
     - On match: `updateMany({ where: { id, consumedAt: null, expiresAt: { gt: now }, attempts: { lt: 5 } }, data: { consumedAt: now } })` requiring `count === 1`.
  2. Use `crypto.timingSafeEqual` over equal-length SHA-256/HMAC digest buffers.
  3. Enforce env-configurable Redis verify limits: **per-identifier (`OTP_VERIFY_LIMIT_IDENTIFIER_1H=15`)** and **per-IP (`OTP_VERIFY_LIMIT_IP_1H=50`)** + explicit `429` before DB lookup when exceeded.
  4. Return **uniform failure status (`401`) and generic message** (`"Invalid or expired verification code."`) with matched floor timing (`~150–250ms` + jitter) for wrong code, expired challenge, consumed challenge, locked challenge, or missing challenge (drop `"X attempts remaining"` disclosure).
- **Risks:** Users hitting 5 wrong guesses wait 15 minutes (or must request after lockout) — communicate generic retry guidance clearly in UI without confirming account status.
- **Tests:** Parallel `Promise.all` (10 concurrent verify requests with wrong & right OTP) ensures only 1 success and max 5 increments; lockout enforced for 15m; generic identical status/body across wrong/expired/consumed/missing; IP >50/h & identifier >15/h return `429`.
- **Effort:** **M**

### 2.C Send Protections (Country Allowlist, Cooldowns, Quotas, Turnstile, Circuit Breaker & Daily Cap)
- **Current state:** No country allowlist (`normalizePhone` accepts any valid international E.164); flat `60s` cooldown + `5 sends/15m` per identifier; IP limit `20/15m` fails open on `null` IP; zero bot protection; zero global circuit breaker; zero daily send cap; no device/session cap.
- **Code changes:**
  1. **Strict E.164 normalization + Country allowlist BEFORE provider or challenge DB write:** Validate against `libphonenumber-js` + env `OTP_ALLOWED_COUNTRY_CODES` (default `"+91"`). Unsupported countries rejected early (`400`, zero SMS/WhatsApp provider cost).
  2. **Escalating Cooldowns (cross-channel per identifierHash):** Track recent send step in Redis (`otp:cd:<purpose>:<identifierHash>` TTL 24h): 1st resend `60s`, 2nd consecutive `60s`, 3rd `5m` (`300s`), 4th+ `30m` (`1800s`). Reset on successful verification.
  3. **Multi-Dimensional Quotas in Redis (sliding/fixed window + 24h):**
     - Identifier: `OTP_SEND_LIMIT_IDENTIFIER_1H=3`, `OTP_SEND_LIMIT_IDENTIFIER_24H=10`
     - IP: `OTP_SEND_LIMIT_IP_1H=10`, `OTP_SEND_LIMIT_IP_24H=30`
     - Device / Session cookie (`__Host-otp-did` signed HTTP-only browser nonce or authenticated `userId` for PO/profile): `OTP_SEND_LIMIT_DEVICE_1H=5`
  4. **Server-Side Bot Challenge (Cloudflare Turnstile, fail-closed in production):**
     - Require `turnstileToken` on public `send-otp` (and `verify-otp`) + validate against `https://challenges.cloudflare.com/turnstile/v0/siteverify` with `TURNSTILE_SECRET_KEY`, checking `success === true`, expected `hostname`, and `action === "send_otp"` / `"verify_otp"`. **Fail closed (`403`/`503`) in production** if missing/invalid/secret unset (feature-flagged only during staged rollout, `OTP_BOT_CHALLENGE_ENABLED=true`).
  5. **Global Circuit Breaker & Daily Spend Cap:**
     - `OTP_GLOBAL_SEND_LIMIT_10M` (e.g., `300`): atomic Redis counter over 10-minute window. Exceeding opens circuit -> returns generic `503` (`"Verification service temporarily unavailable."`) + **high-severity alert (`OTP_CIRCUIT_OPEN`)**.
     - `OTP_DAILY_SEND_CAP` (e.g., `2000`): atomic Redis daily UTC/IST counter. Emits **80% warning alert** (`OTP_DAILY_CAP_80_PERCENT`) once/day and blocks at 100% with generic `503` + critical alert (allowlist emergency admin/alert exclusion or fail-safe bypass configurable via `OTP_CIRCUIT_BYPASS` off by default).
- **Files affected:** `apps/api/src/otp/*`, `apps/web/app/api/auth/{send-otp,verify-otp}/route.ts`, `apps/supplier/app/api/auth/{send-otp,verify-otp}/route.ts`, `apps/web` & `apps/supplier` login UI forms (Turnstile widget), `apps/web/lib/contact-verification/*`, `apps/web/app/api/builder/purchase-orders/[id]/send-otp/route.ts`.
- **Risks:** Corporate NAT / shared construction-site Wi-Fi sharing one public IP hitting 10/h/30/d IP limits -> keep limits env-configurable so Ops can tune without deploy; Turnstile outages -> ensure 3s `AbortController` timeout + clear error UI.
- **Tests:** Non-`+91` number rejected without calling Meta/SES/Twilio; escalating cooldown timing tests (`60s -> 5m -> 30m`); 3/h & 10/d identifier, 10/h & 30/d IP, 5/h device caps return `429`; missing/invalid Turnstile token fails closed in prod mode; global 10m spike & 100% daily cap return `503` + emit alert; 80% threshold emits warning once.
- **Effort:** **L**

### 2.D Account Enumeration Mitigation (and Passwordless Signup Product Contract Flag)
- **Current state:**
  - `apps/web/app/api/auth/send-otp/route.ts:111-125` and `apps/supplier/app/api/auth/send-otp/route.ts:92-102` resolve `existingUser`, still call WhatsApp/email providers even if `existingUser === null` (because `verify-otp` auto-creates users), AND leak whether a different `whatsappNumber` exists via `maskedTarget: "+91 ******XXXX"` + expose user existence via `verify-otp` `NOT_FOUND` vs `EXPIRED` vs `INVALID_OTP` vs `409 Conflict`.
- **Code changes:**
  1. **Remove all account/contact existence leaks:** Never return `existingUser.whatsappNumber`'s last 4 digits in `send-otp` response (`maskedTarget` must reflect only the masked input or be omitted with a static generic message `"If this contact is eligible, a verification code has been sent."`), equalize HTTP status (`200`), JSON shape, and apply constant minimum floor + small random jitter (`180ms + randomInt(0, 120)ms`) regardless of whether an account exists.
  2. **Separate Login vs Explicit OTP Sign-Up (`LOGIN_OTP` vs `SIGNUP_OTP` — Confirmed Owner Decision):**
     - **Login (`purpose: "LOGIN_OTP"`):** If `existingUser === null`, **do NOT call WhatsApp/Email providers** while still recording rate-limit counters and running dummy HMAC/delay work for response/timing parity.
     - **Explicit Registration (`purpose: "SIGNUP_OTP"`, WhatsApp-only, Google Sign-In remains optional):** Preserve existing passwordless WhatsApp OTP signup ONLY when the caller explicitly initiates registration on the Sign-Up tab (`intent: "signup"`), protected by **mandatory Cloudflare Turnstile**, **stricter per-IP/device signup caps (`OTP_SIGNUP_LIMIT_IP_1H=3`)**, and **`+91` country allowlist** (if `existingUser` already exists during `signup`, send OTP / verify cleanly without revealing account existence in HTTP response).
- **Files affected:** `apps/api/src/otp/*`, `apps/web/app/api/auth/{send-otp,verify-otp}/route.ts`, `apps/supplier/app/api/auth/{send-otp,verify-otp}/route.ts`, `apps/web/app/(auth)/auth/**`, `apps/supplier/app/sign-in/**`.
- **Tests:** Response body, headers, HTTP status (`200`), and timing variance test comparing known vs unknown accounts; spy test asserting Meta/SES adapters receive `0` calls for unknown accounts on `LOGIN_OTP`.
- **Effort:** **M**

### 2.E Channel Downgrade Prevention (`WhatsApp <-> Email`)
- **Current state:** Email OTP and WhatsApp OTP have separate rate-limit/delivery branches (`send-otp/route.ts:105-142`) and `packages/db/lib/otp-challenge.ts` only checks scope per `(purpose, identifier)`; `apps/web/lib/contact-verification/sms-sender.ts:49-62`, `email-sender.ts:60-76`, and `apps/supplier/lib/otp-email-sender.ts:36-39` **soft-return `{ ok: true }`** when disabled or unconfigured!
- **Code changes:**
  1. **Unified Cross-Channel Accounting:** Bind cooldowns, identifier send caps (`3/h`, `10/d`), IP caps, and verification lockouts to `userId` (when known) AND `canonicalAccountKey` across **both** `WHATSAPP` and `EMAIL` (switching from WhatsApp to Email on the same account shares the same remaining quota and 60s/5m/30m cooldown!).
  2. **Require Identical Bot Challenge & Verified Linked Email Only (Confirmed Owner Decision):** Both channels require Turnstile verification. **Email OTP is strictly restricted to existing accounts with an already-linked verified real email** (`user.email` non-placeholder and `emailVerifiedAt != null`) — unlinked/arbitrary emails are never sent Email OTPs or allowed to register via Email OTP (`LOGIN_OTP` returns uniform silent parity without calling SES).
  3. **Remove Soft-Success Bypasses (`{ ok: true }`):** Update `sms-sender.ts`, `email-sender.ts`, and `otp-email-sender.ts` so in production (`NODE_ENV === "production" && VERCEL_ENV !== "preview"`), missing SMTP/Twilio configuration or `SMS_OTP_ENABLED !== "true"` **returns `{ ok: false, status: 503 }`** cleanly rather than pretending delivery succeeded.
  4. **New-Device / Unrecognized IP Notification:** When `OTP_REQUESTED` arrives from an unseen device/IP hash for an existing account with verified alternate contact, dispatch an asynchronous informational security notice (e.g. email alert on WhatsApp OTP from new device).
- **Files affected:** `apps/api/src/otp/*`, `apps/web/lib/contact-verification/{sms-sender,email-sender,service}.ts`, `apps/supplier/lib/otp-email-sender.ts`.
- **Tests:** Switching WhatsApp -> Email after hitting 60s cooldown or 3/h cap returns `429`; email OTP without Turnstile fails; unlinked email fallback rejected; unconfigured SMTP/SMS in prod env returns `503` (never `{ ok: true }`).
- **Effort:** **M**

### 2.F Infrastructure, Fail-Closed Redis, Safe Client IP & Centralizing Provider Calls in `apps/api`
- **Current state:**
  - Vercel projects lack Redis env vars; `redis-rate-limit.js` fails open to per-instance memory (`189-214`) and clears the whole map at 5,000 keys.
  - All IP checks use spoofable `x-forwarded-for.split(",")[0]` and fail open when `null`; NestJS lacks `trust proxy`.
  - Next.js apps (`web` & `supplier`) call Meta Graph API (`packages/db/lib/login-otp-whatsapp-notification.ts`), SES SMTP (`nodemailer`), and Twilio directly instead of `apps/api`.
  - **Bypass:** `apps/api/src/builder/purchase-orders/purchase-orders.controller.ts:52-62` exposes `POST /api/builder/purchase-orders/:id/approve` via `apps/web/app/api/proxy/[...slug]/route.ts` with **zero OTP check**.
- **Code changes:**
  1. **Fail-Closed Redis Mode (`rate-limit-strict.ts` / `redis-rate-limit.js`):** Add `failClosedOnOutage: true` option used by ALL auth, OTP, admin-login, and throttling paths when `isProductionRuntime()` is true -> throws/returns `503` (`"Service temporarily unavailable"`) if Upstash Redis is unconfigured or errors in production (never fall back to per-instance memory for security limits in prod!). Also replace `memorySlidingBuckets.clear()` at 5,000 keys with LRU single-oldest-key eviction (`map.delete(firstKey)`).
  2. **Safe Client IP Derivation (`getTrustedClientIp` helper):**
     - On Next.js on Vercel: prefer platform-injected **`x-vercel-forwarded-for`** (taking `.split(",")[0]` when present), fallback in local dev to `x-real-ip` / `127.0.0.1`; **NEVER** use raw untrusted client `x-forwarded-for` in production, and **NEVER fail open** when IP cannot be derived (`return "unknown"` -> strict low bucket or `400/403` in prod).
     - On NestJS `apps/api` (`main.ts` & `api/index.ts` & `redis-throttler.storage.ts`): configure Express `set("trust proxy", 1)` explicitly and read `x-vercel-forwarded-for` first (behind Vercel edge), falling back to Express `req.ip`.
  3. **Centralize ALL OTP/WhatsApp/Email/SMS Sending in `apps/api` + Global Throttler:**
     - Move Meta Graph API, SES SMTP, and Twilio calls for `send-otp`, `verify-otp`, `PO_APPROVAL_OTP`, and `contact-verification` out of `apps/web` & `apps/supplier` into dedicated `apps/api` endpoints (`/api/internal/otp/*` protected by `ServiceAuthGuard` + strict `WEB`/`SUPPLIER` service keys + `ApiThrottlerGuard` + `trust proxy`). Thin Next.js routes become Turnstile + CSRF + session validators forwarding to `apps/api`.
     - Remove `AWS SES` / `SMTP_*` / `TWILIO_*` / `WHATSAPP_ACCESS_TOKEN` credentials from `matsrc-web` and `matsrc-supplier` once migrated (keeping credentials solely in `api` — note audit whether non-OTP notification helpers in `apps/web`/`apps/supplier` still use them, migrate or route cleanly).
     - Register `ApiThrottlerGuard` cleanly or cover all OTP/auth/proxy endpoints in `apps/api`.
  4. **Close `PO Approval OTP` Bypass (Keep Disabled by Default):** Keep `NEXT_PUBLIC_REQUIRE_PO_APPROVAL_OTP` disabled (`"false"`) by default per owner preference, **while still removing `builder/purchase-orders/.*/approve` from `apps/web/app/api/proxy/[...slug]/route.ts`** (and wiring `verifyOtpChallenge` inside `apps/api/src/builder/purchase-orders/purchase-orders.service.ts` gated by `REQUIRE_PO_APPROVAL_OTP=true`) so turning PO OTP back on later enforces both paths consistently. Also replace spoofable `getUserCtx` in Next PO routes with `resolveUserCtx`, and fix broken `POST /notifications/whatsapp` call in `apps/web/app/api/builder/purchase-orders/[id]/approve/route.ts:131`.
- **Files affected:** `packages/db/lib/redis-rate-limit.js`, `packages/db/lib/client-ip.ts` (new), `apps/api/src/{main.ts,app.module.ts,common/redis-throttler.storage.ts,otp/*,builder/purchase-orders/*}`, `apps/api/api/index.ts`, `apps/web/app/api/proxy/[...slug]/route.ts`, `apps/web/app/api/{auth/*,builder/purchase-orders/*,builder/profile/contact-verification/*}`, `apps/supplier/app/api/auth/*`.
- **Tests:** Spoofed `X-Forwarded-For: 1.2.3.4` header ignored when `x-vercel-forwarded-for` differs; null IP never bypasses limit; Redis outage in `NODE_ENV=production` fails closed (`503`) on OTP routes; `POST /api/proxy/builder/purchase-orders/:id/approve` rejected or OTP-enforced.
- **Effort:** **L**

### 2.G Audit Events & PII / OTP Log Scrubbing
- **Current state:** `whatsapp.controller.ts` logs raw `status.recipient_id` (`L196-198`), raw `firstMessage.from` + `messageText` (`L214-216`), raw reply errors with `phone` (`L288`), and writes unmasked `phone`/`text`/`recipientPhone` to `AuditLog` (`L240-246,278,296,348`). Additional leaks exist in `whatsapp-auth.service.ts:116,118`, `whatsapp-router.service.ts:214`, `whatsapp-audit.helper.ts:78-82`, `mock-whatsapp-send.adapter.ts:17`, `notification.service.ts:408`, and `WhatsAppMessageLog.phoneNumber` (`login-otp-whatsapp-notification.ts:291`).
- **Code changes:**
  1. **Emit Structured Security Audit Events:** Create `OtpAuditEvent` helper logging `OTP_REQUESTED`, `OTP_SENT`, `OTP_VERIFIED`, `OTP_FAILED`, `OTP_LOCKED`, `OTP_RATE_LIMITED`, `OTP_CIRCUIT_OPEN` to `AuditLog` with **masked identifier** (`******1234` or `u***@domain.com`), `ipHash` (HMAC/SHA-256 with `AUDIT_LOG_SALT`), `channel`, `purpose`, `outcome`, and `latencyMs` — **never** plaintext OTPs or full phone numbers.
  2. **Scrub Existing PII Log Leaks:**
     - `apps/api/src/whatsapp/whatsapp.controller.ts:196-198,214-216,240-246,278,288,296,348`: mask phone via `maskPhone()`, omit or truncate/classify `messageText` (do NOT log arbitrary inbound text bodies that could contain OTPs/bank details; log `messageType`, `keywordCategory`, `textLength`), store `phoneMasked` + `phoneHash` in `AuditLog.metadata` instead of raw `phone`.
     - `apps/api/src/whatsapp/whatsapp-auth.service.ts:116,118`: remove/replace with `maskPhone`.
     - `apps/api/src/whatsapp/whatsapp-router.service.ts:214` & `whatsapp-audit.helper.ts:78-82`: mask phone & sanitize escalation snippet.
     - `apps/api/src/whatsapp/adapters/mock-whatsapp-send.adapter.ts:17`: mask `to` and redact template parameter values (`[REDACTED_PARAMS]`) when logging!
     - `packages/db/lib/login-otp-whatsapp-notification.ts:291` & `notification.service.ts:408`: store masked `phoneNumber` (`******1234`) + optional `recipientHash` in log tables (note: check if Admin WhatsApp Alerts UI searches logs by full phone; if needed, hash lookup).
     - Wrap `console.error` in OTP route `catch` blocks so only `error.code` / `error.message` (sanitized) is logged, never full Prisma error payloads.
- **Tests:** Log-capture Vitest assertions across `whatsapp.controller.spec.ts`, `mock-whatsapp-send.adapter`, and OTP flows confirming regex for 10-digit Indian phones (`[6-9]\d{9}`) or 6-digit OTPs NEVER appears in `Logger`/stdout/mock `AuditLog` writes.
- **Effort:** **M**

### 2.H Database Model (`OtpChallenge`), Cleanup Cron & Migration Plan
- **Current state:** `packages/db/prisma/schema.prisma:312-362` has `OtpChallenge` storing plaintext `identifier`, `otpHash`/`otpSalt`, `usedAt`, overloaded by `otp-login-token.ts` (`purchaseOrderId: "login-token:..."`), with no `identifierHash`, no `ipHash`, and no cleanup job.
- **Code changes (Schema + Migration Plan — NO DB changes run now):**
  1. Introduce dedicated `AuthLoginToken` (or keep `OtpLoginToken` separated from `OtpChallenge` so `OtpChallenge` stays clean) and update `OtpChallenge` model to match hardened fields:
     - `id` (`cuid()`), `identifierHash` (`String`), `identifierMasked` (`String`), `channel` (`OtpChannel`), `purpose` (`OtpPurpose`), `codeHash` (`String`), `attempts` (`Int @default(0)`), `expiresAt` (`DateTime`), `consumedAt` (`DateTime?`), `createdAt` (`DateTime @default(now())`), `ipHash` (`String?`), plus delivery tracking (`deliveryStatus`, `providerMessageId`, `lastError`).
     - Indexes: `@@index([identifierHash, purpose, createdAt])`, `@@index([expiresAt])`, `@@index([consumedAt])`.
  2. **24h Expired-Row Cleanup Cron:** Add `POST /api/otp/cron/cleanup` (CRON_SECRET-protected, `@Cron` schedule in `apps/api/vercel.json`) deleting rows where `expiresAt < NOW() - INTERVAL '24 hours'` in batches of `1000`.
  3. **Safe Migration & Rollback Plan:**
     - **Forward migration:** Additive migration first (add nullable `identifierHash`, `identifierMasked`, `codeHash`, `consumedAt`, `ipHash` alongside existing `identifier`, `otpHash`, `otpSalt`, `usedAt` OR introduce `OtpChallengeV2` while dual-writing/backfilling during deploy), deploy code reading/writing new fields, then run second cleanup migration after 48h to drop deprecated columns (`identifier` plaintext, `otpSalt`).
     - **Rollback:** Because existing `usedAt`/`otpHash` columns stay intact during Migration 1, reverting application code rolls back seamlessly with zero data loss; Migration 2 is applied only after stability soak.
- **Files affected:** `packages/db/prisma/schema.prisma`, new migration SQL under `packages/db/prisma/migrations/`, `apps/api/src/otp/otp-cleanup.controller.ts`, `apps/api/vercel.json`.
- **Effort:** **M**

### 2.I Provider-Side Spend & Volume Controls (MANUAL)
Detailed step-by-step instructions provided in Section 7.5 for **Meta Business Manager (WhatsApp Cloud API)**, **AWS SES / SMTP**, and **Twilio**.

---

## 5. Rollout Order, Feature Flags & PR Breakdown

### Recommended Dependency & PR Order

| PR # | Name & Workstream | Dependencies | Effort | Feature Flags / Safe Rollout |
|---|---|---|---|---|
| **PR 1** | **Upstash Redis Provisioning + Fail-Closed Rate Limiter + Trusted Client IP + Secret Rotation** *(Cross-cutting)* | Owner provisions Upstash Redis (Manual 7.1) & rotates `.env.example:251` key | **M** | `RATE_LIMIT_FAIL_CLOSED=false` -> verify Redis connectivity in logs -> set `true` in prod. Remove exposed literal in `.env.example:251`. |
| **PR 2** | **Host Lockdown (`admin.buildohub.in`), Headers & Remove Dead `/api/auth/verify-mfa`** *(WS1.1, WS1.4, WS1.9 headers)* | None | **S** | Deploy `ADMIN_HOST_LOCKDOWN=true`, `ADMIN_ALLOWED_HOSTS=admin.buildohub.in`, `ADMIN_CSP_MODE=report-only` for 7 days -> switch to `enforce`. |
| **PR 3** | **Cross-App Trust Isolation & NestJS Deny-by-Default RBAC Guard + CI Reflection Test** *(WS1.2 code, WS1.7 guards)* | Set `ADMIN/WEB/SUPPLIER_SERVICE_SECRET` & `*_ASSERTION_SECRET` in Vercel (Manual 7.3) | **M** | Dual-accept during env push (`ALLOW_SHARED_SERVICE_SECRETS=true` -> verify -> `false`). Move `PublicCatalogController` out of `src/admin/`. Fix `CatalogController` DTOs & `/api/auth/set-role`. |
| **PR 4** | **Revocable `__Host-` Sessions + CSRF Origin/Token (+ Cloudflare Access Edge Hook Disabled Until Ready)** *(WS1.2, WS1.5)* | PR 2 & PR 3 | **M** | Deploy `AdminSession` table + `__Host-` cookies + CSRF checks now; wire `CLOUDFLARE_ACCESS_AUD` verification hook behind `ADMIN_EDGE_GATEWAY_REQUIRED=false` (`Deferred` until owner enables Cloudflare Access). |
| **PR 5** | **Admin Mandatory MFA (WebAuthn + TOTP), Invite-Only Provisioning, Step-Up Auth (+ Optional Google SSO Hook)** *(WS1.3, WS1.6)* | PR 4 (`AdminSession`); `ADMIN_MFA_ENCRYPTION_KEY` | **L** | Keep existing active `SUPER_ADMIN` accounts enabled with forced password rotation + MFA enrollment (`ADMIN_MFA_ENFORCEMENT=grace` 7d -> `required`); pre-enroll break-glass hardware accounts; `ADMIN_STEP_UP_ENFORCED=true`. |
| **PR 6** | **Multi-Role Admin Assignments, Four-Eyes Approval (`₹10L`), Append-Only `AuditLog` + PII Masking + Remove Direct `DATABASE_URL` from `apps/admin`** *(WS1.7, WS1.8, WS1.9)* | PR 3 & PR 5 | **L** | Add `AdminRoleAssignment` (supporting multiple roles per user) & backfill active admins; `FOUR_EYES_PAYOUT_THRESHOLD_INR=1000000`; apply `AuditLog` trigger/REVOKE; migrate `apps/admin` Prisma callers to `apps/api`; remove `DATABASE_URL` from `matsrc-admin`. |
| **PR 7** | **Workstream 2 Part 1: `OtpChallenge` Migration + `OTP_PEPPER` + Centralize OTP Engine in `apps/api` + Scrub PII Logs** *(WS2.A, 2.B, 2.F, 2.G, 2.H)* | PR 1 (Redis), `OTP_PEPPER`, Meta/SES/Twilio in `api` | **L** | Migration Phase 1 (additive columns); feature flag `OTP_V2_CENTRALIZED_ENGINE=true`; clean up `whatsapp.controller.ts` & adapter PII logs; close `purchase-orders` proxy bypass. |
| **PR 8** | **Workstream 2 Part 2: Turnstile Bot Challenge, `+91` Allowlist, Cross-Channel Caps, Enumeration Parity, Circuit Breaker & Monitoring** *(WS2.C, 2.D, 2.E, WS1.10)* | PR 7 + Owner creates Turnstile keys (Manual 7.4) | **L** | `OTP_BOT_CHALLENGE_ENABLED` & `OTP_ENUMERATION_PARITY` flags; test staging; enable 24h cleanup cron & security alerting + runbook (`docs/runbooks/`). |

*(PR 2 and PR 3 can run in parallel right after PR 1; PR 7 can start in parallel with PR 4/5 once PR 1 & PR 3 land.)*

---

## 6. Environment Variables & Configuration Matrix

*(Placeholder values only; **NO secrets printed**.)*

| Variable | Type | Where to Set | Purpose & Default |
|---|---|---|---|
| `UPSTASH_REDIS_REST_URL` | Config | `api`, `matsrc-admin`, `matsrc-web`, `matsrc-supplier` | Upstash REST endpoint (`https://<id>.upstash.io`) for atomic rate limits, OTP quotas, `jti` replay cache |
| `UPSTASH_REDIS_REST_TOKEN` | **Secret** | `api`, `matsrc-admin`, `matsrc-web`, `matsrc-supplier` | Upstash REST bearer token |
| `RATE_LIMIT_FAIL_CLOSED` | Config | All 4 apps | Set `"true"` in production so rate limiters return `503` instead of falling back to per-instance memory |
| `ADMIN_ALLOWED_HOSTS` | Config | `matsrc-admin` | Comma-separated host allowlist (`admin.buildohub.in`) |
| `CLOUDFLARE_ACCESS_TEAM_DOMAIN` | Config | `matsrc-admin` | `https://<team>.cloudflareaccess.com` for verifying `Cf-Access-Jwt-Assertion` |
| `CLOUDFLARE_ACCESS_AUD` | Config | `matsrc-admin` | Cloudflare Access application Audience (`AUD`) tag |
| `ADMIN_EDGE_GATEWAY_REQUIRED` | Config | `matsrc-admin` | Rollout flag (`"true"` once Cloudflare Access is verified active) |
| `ADMIN_SERVICE_SECRET` / `ADMIN_ASSERTION_SECRET` | **Secret** | **`matsrc-admin` + `api` ONLY** | Isolated service key + HS256 assertion signing secret for Admin -> API calls |
| `WEB_SERVICE_SECRET` / `WEB_ASSERTION_SECRET` | **Secret** | **`matsrc-web` + `api` ONLY** | Isolated credentials for Web -> API calls (cannot sign admin assertions) |
| `SUPPLIER_SERVICE_SECRET` / `SUPPLIER_ASSERTION_SECRET` | **Secret** | **`matsrc-supplier` + `api` ONLY** | Isolated credentials for Supplier -> API calls (cannot sign admin assertions) |
| `ALLOW_SHARED_SERVICE_SECRETS` | Config | `api` | Rollout flag (`"false"` once per-service secrets are active in all Vercel projects) |
| `ADMIN_MFA_ENCRYPTION_KEY` | **Secret** | `api` (and `matsrc-admin` during transition) | 32-byte hex/base64 key (AES-256-GCM) for encrypting stored TOTP secrets |
| `ADMIN_WEBAUTHN_RP_ID` / `ADMIN_WEBAUTHN_ORIGIN` | Config | `matsrc-admin` / `api` | `"buildohub.in"` (or `"admin.buildohub.in"`) & `"https://admin.buildohub.in"` |
| `GOOGLE_ADMIN_CLIENT_ID` / `GOOGLE_ADMIN_CLIENT_SECRET` | Config / **Secret** | `matsrc-admin` | Dedicated OAuth client scoped solely to admin Google Workspace SSO |
| `GOOGLE_WORKSPACE_ALLOWED_DOMAIN` | Config | `matsrc-admin` | `"buildohub.in"` enforced against Google `hd` claim & email suffix |
| `ADMIN_MFA_ENFORCEMENT` | Config | `matsrc-admin`, `api` | `"optional"` \| `"grace"` \| `"required"` |
| `ADMIN_CSP_MODE` | Config | `matsrc-admin` | `"report-only"` -> `"enforce"` |
| `FOUR_EYES_PAYOUT_THRESHOLD_INR` | Config | `api` | Confirmed default `"1000000"` (₹10,00,000) requiring two-person approval on supplier payouts |
| `AUDIT_LOG_SALT` | **Secret** | `api` | Random 32-byte salt for deterministic `ipHash` & `userAgentHash` without storing raw IP PII |
| `OTP_PEPPER` | **Secret** | `api` | Random 32-byte secret for HMAC-SHA256 `OtpChallenge.codeHash` (API refuses prod boot if missing) |
| `OTP_ALLOWED_COUNTRY_CODES` | Config | `api` | Comma-separated allowlist, default `"+91"` |
| `OTP_SEND_LIMIT_IDENTIFIER_1H` / `_24H` | Config | `api` | Defaults `"3"` / `"10"` |
| `OTP_SEND_LIMIT_IP_1H` / `_24H` | Config | `api` | Defaults `"10"` / `"30"` |
| `OTP_SEND_LIMIT_DEVICE_1H` | Config | `api` | Default `"5"` |
| `OTP_VERIFY_LIMIT_IDENTIFIER_1H` / `_IP_1H` | Config | `api` | Defaults `"15"` / `"50"` |
| `OTP_GLOBAL_SEND_LIMIT_10M` / `OTP_DAILY_SEND_CAP` | Config | `api` | Circuit breaker & daily cap (e.g., `"300"` / `"2000"`, alerts at 80%) |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Config | `matsrc-web`, `matsrc-supplier` | Public Cloudflare Turnstile widget site key |
| `TURNSTILE_SECRET_KEY` | **Secret** | `api`, `matsrc-web`, `matsrc-supplier` | Cloudflare Turnstile server-side verification secret |
| `OTP_BOT_CHALLENGE_ENABLED` | Config | `api`, `matsrc-web`, `matsrc-supplier` | `"true"` in production (fail-closed) |
| `SECURITY_ALERT_WEBHOOK_URL` / `SECURITY_ALERT_EMAIL` | **Secret** / Config | `api`, `matsrc-admin` | Destination for break-glass, lockout, circuit-open, and anomaly alerts |

---

## 7. Manual (Non-Code) Tasks Checklist (Step-by-Step for Owner)

### 7.1 Immediately Rotate Exposed Secret & Provision Upstash Redis
1. **Rotate `ANTHROPIC_API_KEY`** that was committed at `.env.example:251`: Anthropic Console -> API Keys -> **Revoke** the exposed key, generate a new key, update `ANTHROPIC_API_KEY` in Vercel `matsrc-web` (`production`, `preview`).
2. **Provision Upstash Redis (or Vercel Marketplace Upstash integration):**
   - Vercel Dashboard -> Team `dheerans-projects` -> **Storage / Integrations -> Browse Marketplace -> Upstash Redis**.
   - Create a database in region **`ap-south-1` (Mumbai)** or **`ap-southeast-1` (Singapore)** (matching `api`'s `sin1` region for lowest latency).
   - Connect/copy `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` into **all four projects** (`api`, `matsrc-admin`, `matsrc-web`, `matsrc-supplier`) for `Production` (and `Preview` if preview rate testing desired).

### 7.2 Cloudflare Access, DNS & WAF in Front of `admin.buildohub.in`
1. **Verify/Move DNS for `buildohub.in` to Cloudflare (`NEEDS MANUAL CHECK` of current DNS host):**
   - If `buildohub.in` is not yet on Cloudflare, add zone `buildohub.in` in Cloudflare (or create a CNAME `admin.buildohub.in -> cname.vercel-dns.com` proxied with **Orange Cloud** enabled; keep root/other records intact, verify SSL/TLS mode is **Full (Strict)**).
   - Ensure Vercel `matsrc-admin` -> **Settings -> Domains** still recognizes `admin.buildohub.in` (if using Cloudflare proxy with Vercel, use Cloudflare SSL Full (Strict) and allow `.well-known/acme-challenge` or configure Vercel custom origin cert).
2. **Configure Cloudflare Zero Trust (Access) Policy:**
   - Cloudflare Dashboard -> **Zero Trust -> Settings -> Authentication -> Login Methods -> Add Google Workspace**: enter dedicated OAuth Client ID/Secret scoped to `buildohub.in`.
   - Zero Trust -> **Access -> Applications -> Add an application -> Self-hosted**:
     - Application name: `BuildOHub Admin Portal`
     - Session Duration: **`8 hours`**
     - Domain: `admin.buildohub.in`, Path: *(leave blank to cover entire host `/*`)*
   - Add **Allow Policy**:
     - Policy name: `BuildOHub Staff Only`
     - Include: **Emails ending in `@buildohub.in`** (or explicit **Access Group** listing authorised admin emails)
     - Require: **Authentication Method (`mfa` / `hwk` hardware key)** + Country allowlist (`IN` if all admins operate from India; optional break-glass emergency group).
   - Copy **Application Audience (`AUD`) Tag** (`CLOUDFLARE_ACCESS_AUD`) and Team Domain (`CLOUDFLARE_ACCESS_TEAM_DOMAIN`) into Vercel `matsrc-admin`.
3. **Configure Cloudflare WAF & Rate Limiting on `admin.buildohub.in`:**
   - Cloudflare -> **Security -> WAF -> Rate limiting rules**:
     - Rule 1 (`Admin Auth Brute Force`): URI Path starts with `/api/auth/` OR equals `/sign-in` AND Method in (`POST`) -> **`5 requests per 1 minute` per IP** -> Action: **Block for 15 minutes**.
     - Rule 2 (`Admin Global Flood`): Hostname equals `admin.buildohub.in` -> **`120 requests per 1 minute` per IP** -> Action: **Managed Challenge**.
   - **Security -> Settings**: Enable **Bot Fight Mode** / Browser Integrity Check on `admin.buildohub.in`.
4. **Vercel Deployment Protection & API Network Restriction:**
   - Vercel -> `matsrc-admin` -> **Settings -> Deployment Protection -> Vercel Authentication**: keep **All Previews** protected (`all_except_custom_domains` or `Only Preview Deployments`), plus code-level `Host` check blocks all `*.vercel.app` requests at runtime.
   - Vercel -> `api` (`prj_peb1fVXCo5qhsfpgPFUa9pooJeek`):
     - **Settings -> Deployment Protection -> Vercel Authentication**: change from `all_except_custom_domains` to **`Standard Protection`** (or **All Deployments**, ensuring `VERCEL_AUTOMATION_BYPASS_SECRET` is configured cleanly on `matsrc-admin`, `matsrc-web`, `matsrc-supplier` AND `service-auth.ts` sends `x-vercel-protection-bypass` — NOTE: verify Meta WhatsApp webhook + Vercel Crons bypass if protecting production URL, OR move `api` behind a custom domain proxied through Cloudflare WAF blocking `/api/admin/*` from external IPs unless carrying a Cloudflare/Origin secret!).
     - Recommended zero-breakage API network lock: Add a custom domain `internal-api.buildohub.in` (proxied on Cloudflare with a WAF rule blocking `/api/admin/*` directly from external browsers) OR add a Vercel Firewall rule on `api` / shared origin header check (`X-Origin-Verify`) between Next apps and `api` — plus isolated `ADMIN_SERVICE_SECRET` / `ADMIN_ASSERTION_SECRET` guarantees unauthenticated callers receive `401` even on public routes.

### 7.3 Isolate Vercel Secrets & Clean Up Old Env Vars
1. Generate 6 distinct 32-byte random secrets (`openssl rand -hex 32`):
   - `ADMIN_SERVICE_SECRET`, `ADMIN_ASSERTION_SECRET` -> add to `api` + `matsrc-admin` ONLY
   - `WEB_SERVICE_SECRET`, `WEB_ASSERTION_SECRET` -> add to `api` + `matsrc-web` ONLY
   - `SUPPLIER_SERVICE_SECRET`, `SUPPLIER_ASSERTION_SECRET` -> add to `api` + `matsrc-supplier` ONLY
2. Once PR 3 finishes dual-accept soak: set `ALLOW_SHARED_SERVICE_SECRETS=false` and delete shared `INTERNAL_SERVICE_KEY` & `IDENTITY_ASSERTION_SECRET`.
3. Generate `OTP_PEPPER` & `AUDIT_LOG_SALT` (`openssl rand -hex 32`) -> add to `api`.
4. Generate `ADMIN_MFA_ENCRYPTION_KEY` (`openssl rand -hex 32`) -> add to `api` & `matsrc-admin`.
5. Delete unused `NEXT_PUBLIC_API_URL` from Vercel `matsrc-admin` (`Production`).
6. Configure Google Cloud Console -> separate Admin OAuth App with Authorized Redirect URI `https://admin.buildohub.in/api/auth/callback/google` (`Internal` user type inside your Google Workspace organization if using Google Workspace!).

### 7.4 Turnstile Bot Protection
1. Cloudflare Dashboard -> **Turnstile -> Add site** (`buildohub.in`, `supplier.buildohub.in`, `Managed` mode).
2. Add `NEXT_PUBLIC_TURNSTILE_SITE_KEY` & `TURNSTILE_SECRET_KEY` to Vercel (`matsrc-web`, `matsrc-supplier`, `api`).

### 7.5 Provider Spend & Volume Caps (WhatsApp Cloud API, SES, Twilio)
1. **Meta Business Manager (WhatsApp Cloud API):**
   - Go to **business.facebook.com -> Billing & Payments -> Payment Settings -> Account Spending Limit -> Set Account Spending Limit** (set conservative monthly INR/USD cap + threshold alerts at 50% / 80%).
   - Go to **WhatsApp Manager -> Overview -> Limits / Messaging Insights**: monitor Authentication template volume (`buildohub_login_otp`, `po_approval_otp`); in **developers.facebook.com -> App Dashboard -> Alerts / Rate Limits**, enable email alerts for unexpected template spikes or error spikes.
   - Verify template TTL copy (`buildohub_login_otp`) states **5 minutes** to match new backend TTL.
2. **AWS SES / SMTP:**
   - AWS Console -> **SES -> Reputation dashboard & Account dashboard -> Daily sending quota**: request quota appropriate for baseline traffic (do not leave overly high burst quotas unmonitored) + configure **AWS Budgets / CloudWatch Billing Alarm** on SES charges + CloudWatch alarm on `Send` count per 5 minutes (> threshold triggers SNS email).
3. **Twilio (SMS / WhatsApp fallback):**
   - Twilio Console -> **Billing -> Usage Triggers -> Create Usage Trigger**: set daily & monthly dollar cap notifications + auto-suspend subaccount trigger at hard ceiling.
   - Twilio Console -> **Messaging -> Settings -> Geo Permissions -> SMS Geo Permissions**: **uncheck every country except India (`+91`)** (eliminates international SMS toll-fraud pumping at the carrier layer).

### 7.6 PostgreSQL Hardening & Log Drain
1. **Vercel Log Drain:** Vercel Team Settings -> **Log Drains -> Add Drain** (Axiom / Datadog / BetterStack) covering all 4 projects, retention `>= 180 days`.
2. **Least-Privilege Runtime DB User (`packages/db/scripts/least-privilege-runtime-user.sql`):** Provision `matsrc_runtime` (read/write only, no DDL), add `REVOKE UPDATE, DELETE, TRUNCATE ON "AuditLog" FROM matsrc_runtime`, apply migration trigger making `AuditLog` append-only, keep `DIRECT_URL` exclusively for migrations, and once PR 6 lands remove `DATABASE_URL` from Vercel `matsrc-admin`.
3. **Existing Admin Accounts Audit (`NEEDS MANUAL CHECK`):** Review current `User` rows with `role IN ('ADMIN', 'SUPER_ADMIN')`, deactivate any test/stale accounts, and rotate passwords + enroll MFA for active staff.

---

## 8. Comprehensive Test Plan

| Category | Exact Automated / Verification Tests to Add | Target Assertion |
|---|---|---|
| **Host Lockdown** | Middleware unit test on `apps/admin` (`Host` = `matsrc-admin.vercel.app`, `evil.com`, `x-forwarded-host` spoof, `admin.buildohub.in`) | Non-allowlisted hosts return `404` with no redirect (`Location` absent) & `X-Robots-Tag: noindex, nofollow, noarchive` |
| **Edge Gateway & Network Restriction** | Middleware test checking missing/invalid `Cf-Access-Jwt-Assertion` when `ADMIN_EDGE_GATEWAY_REQUIRED=true`; curl test against `api` `/api/admin/*` | Unauthenticated external requests fail (`401`/`403`); API rejects unauthenticated / non-admin-secret requests |
| **Admin RBAC Reflection** | NestJS `DiscoveryService` reflection test scanning all non-`@Public()` controllers | Build fails if ANY admin controller or route method lacks `ServiceAuthGuard`, `RoleGuard`, and non-empty `@Roles(...)` |
| **Role & Cross-App Boundary** | API integration tests sending `web` (`BUILDER`), `supplier` (`SUPPLIER`), `SUPPORT`, `KYC_REVIEWER`, `FINANCE` tokens to all admin endpoints | Wrong role returns `403`; assertion signed with `WEB_ASSERTION_SECRET` / `SUPPLIER_ASSERTION_SECRET` claiming `ADMIN` returns `401`; replayed `jti` returns `401` |
| **Step-Up & Four-Eyes** | API tests on KYC/payout/role/export endpoints without fresh `<5m` step-up & self-approval test | Returns `403 STEP_UP_REQUIRED` / `409 SELF_APPROVAL_FORBIDDEN` |
| **Admin MFA, SSO, Sessions** | Unit/integration tests for non-`@buildohub.in` Google `hd`, unverified email, invite expiry, lockout after 5 fails, WebAuthn/TOTP verify, `__Host-` cookie flags, idle 20m / abs 8h expiry, logout/demotion immediate revocation, CSRF Origin/token mismatch | All bypass attempts fail (`401`/`403`); cookie asserts `HttpOnly; Secure; SameSite=Strict` and no `Domain` |
| **Verify-MFA Removal & Proxy Close** | Verify `POST /api/auth/verify-mfa` returns `404`; test `POST /api/proxy/builder/purchase-orders/:id/approve` | Blocked (`404`/`403`) or OTP-enforced |
| **Audit Immutability & PII Masking** | DB test trying `UPDATE`/`DELETE` on `AuditLog` as `matsrc_runtime`; API test fetching vendor/buyer/KYC views & click-to-reveal | DB raises exception; PII masked by default; view & reveal emit `AuditLog` with `ipHash` |
| **OTP Generation, Lockout & Concurrency** | Unit test missing `OTP_PEPPER` in prod fails startup; 10 concurrent `verify` calls test; >5 attempts triggers 15m lockout; expired (>5m) & replayed challenge rejected | Only 1 atomic consumption possible; uniform `401` generic body + timing across wrong/expired/missing/locked |
| **OTP Pumping, Bot, Country & Channel Downgrade** | `+1`/`+44` numbers fail (`400`, 0 provider calls); missing/bad Turnstile fails closed (`403`); burst sends (>3/h id, >10/h IP, >5/h device) return `429`; escalating cooldown `60s->5m->30m`; cross-channel WhatsApp->Email shares quota/cooldown; global 10m burst returns `503` + alert | 0 provider calls on blocked requests; `429`/`503` enforced consistently |
| **Enumeration Parity** | Integration comparison of known vs unknown accounts on `send-otp` & `verify-otp` | Identical status (`200`), body, and statistical timing band; 0 WhatsApp/Email sends for unknown account on `LOGIN_OTP` |
| **Limiter Fail-Closed & IP Spoof** | Redis outage mock with `NODE_ENV=production` + spoofed `X-Forwarded-For` vs `x-vercel-forwarded-for` | Outage returns `503` (`fail-closed`); spoofed `X-Forwarded-For` does not evade IP rate limit |
| **No PII / OTP Logs** | Log spy tests across `whatsapp.controller.spec.ts`, `mock-whatsapp-send.adapter`, `otp` controller specs | Zero 10-digit phone numbers or 6-digit OTPs appear in logs or `AuditLog.metadata` |

---

## 9. Risk Register & Mitigations

| Risk | Impact | Likelihood | Mitigation |
|---|---|---|---|
| **Admin lockout during MFA or Cloudflare Access rollout** | High | Medium | Create & test 2 physical break-glass `SUPER_ADMIN` hardware keys BEFORE enforcing Cloudflare Access & `ADMIN_MFA_ENFORCEMENT=required`; run 7-day `grace` period first. |
| **Breaking new user signups if `send-otp` stops calling provider for unknown accounts (`2.D`)** | High | High | Clarify product flow upfront (Question #1 below): separate explicit `SIGNUP_OTP` (strict Turnstile + IP cap) from silent-parity `LOGIN_OTP`, OR require Google SSO/onboarding for new accounts. |
| **Legitimate Indian suppliers/buyers behind shared site/office NAT hitting 10/h or 30/d IP caps** | Medium | Medium | Make all quota limits env-configurable, exempt verified Turnstile + authenticated users on PO/profile OTP from strict unauthenticated IP thresholds, and monitor `OTP_RATE_LIMITED` metrics during week 1. |
| **Vercel Serverless cold-start Redis latency / transient Upstash timeouts failing OTP login (`503`)** | Medium | Low-Med | Deploy Upstash Redis in `ap-south-1` / `ap-southeast-1` alongside Vercel `api` (`sin1`), use Upstash REST pipeline (`fetch` without persistent TCP handshake issues in serverless), keep 2s timeout + 1 retry. |
| **Nonce CSP breaking inline styles/scripts in `apps/admin`** | Medium | Medium | Roll out with `Content-Security-Policy-Report-Only` + `/api/csp-report` logging for 7 days (`ADMIN_CSP_MODE=report-only`) before switching to enforcing. |
| **`SameSite=Strict` logging out admins arriving via external links** | Low | Medium | Keep `SameSite=Strict` on `__Host-` session cookie and `SameSite=Lax` solely on short-lived OAuth PKCE/state cookies; Cloudflare Access session handles re-auth seamlessly if needed. |

---

## 10. Not Covered / Assumptions
- **Database migrations are NOT planned to execute against production during discovery/planning** (`AGENTS.md` / strict run rules); migrations will run explicitly during PR deployment via `DIRECT_URL`.
- **External SaaS settings cannot be read from code (`NEEDS MANUAL CHECK`):** DNS registrar for `buildohub.in`, existing Cloudflare zone setup, Meta WhatsApp Business spending limits, Twilio Geo Permissions, AWS SES account sending quotas, and current production `User` rows where `role IN ('ADMIN','SUPER_ADMIN')` or legacy seeded admins.
- **Buyer/Supplier end-user web apps (`apps/web`, `apps/supplier`) MFA, non-OTP `apps/web` notification helper migration (`twilio-whatsapp.ts`), and `apps/supplier/app/api/public/listings` raw supplier price leakage** were flagged in discovery (`A4`) and are called out as adjacent follow-ups outside the admin/OTP scope unless you want them included.

---

## 11. Confirmed Owner Decisions (Approved Baseline)

1. **OTP Sign-Up & Google Sign-In:** Continue supporting passwordless WhatsApp OTP sign-up via explicit `SIGNUP_OTP` (Turnstile-protected + tight per-IP caps), while `LOGIN_OTP` avoids calling providers for unknown accounts with uniform response/timing parity. Google Sign-In remains optional for buyers/suppliers.
2. **Verified-Email-Only Email OTP:** Restrict Email OTP exclusively to existing accounts that already have a verified real email (`emailVerifiedAt != null` and non-placeholder).
3. **PO Approval OTP:** Keep disabled by default (`NEXT_PUBLIC_REQUIRE_PO_APPROVAL_OTP` unset/`false`) for now while still closing the `/api/proxy/builder/purchase-orders/:id/approve` bypass so OTP can be enabled safely later.
4. **Cloudflare Access / Edge Gateway:** Deferred to a later infra phase (code hook stays off behind `ADMIN_EDGE_GATEWAY_REQUIRED=false`; host lockdown in Next.js middleware + isolated service secrets deploy immediately).
5. **Multi-Role Admin RBAC & Four-Eyes Threshold:** Use the 5 roles (`KYC_REVIEWER`, `SUPPORT`, `DISPUTE_MANAGER`, `FINANCE`, `SUPER_ADMIN`) with **multi-role assignment** (`AdminRoleAssignment` join table so one staff member can hold multiple roles) and set `FOUR_EYES_PAYOUT_THRESHOLD_INR="1000000"`.
6. **Active Admins:** Keep existing `SUPER_ADMIN` account(s) active (migrating them through forced credential rotation + mandatory MFA enrollment with break-glass safety).
7. **Remaining Manual Action Prior to Prod Cutover:** Rotate the `ANTHROPIC_API_KEY` at `.env.example:251` and provision Upstash Redis + Turnstile keys when ready for PR 1 / PR 7–8.

