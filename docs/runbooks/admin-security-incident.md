# BuildOHub Admin & Authentication Security Incident Runbook

**Severity SLA:** P0 incidents must start containment within **15 minutes**. Under **CERT-In Directions (28 April 2022)**, reportable cyber security incidents affecting Indian infrastructure/data must be reported within **6 hours** of noticing or being brought to notice.

---

## 1. Immediate Containment Actions

### A. Revoke All Active Admin Sessions Immediately
Connect with an emergency migration/admin PostgreSQL role (`DIRECT_URL`, never `matsrc_runtime`) and revoke all active admin sessions:

```sql
UPDATE "AdminSession"
SET "revokedAt" = NOW(), "revokeReason" = 'INCIDENT_RESPONSE'
WHERE "revokedAt" IS NULL;
```

To force credential rotation & fresh MFA enrollment across all non-break-glass admins:

```sql
UPDATE "AdminCredential"
SET "mustRotatePassword" = TRUE;
```

### B. Emergency OTP Circuit Breaker / Edge Lock
In Vercel Dashboard (`matsrc-api`, `matsrc-web`, `matsrc-supplier`):
1. If active OTP pumping is occurring:
   - Lower `OTP_GLOBAL_SEND_LIMIT_10M` (e.g. `10`) or `OTP_DAILY_SEND_CAP` (`1`), **or**
   - Temporarily set `NOTIFICATION_ENGINE_WHATSAPP_MODE="off"` on `matsrc-api` (and disable the `LOGIN_OTP` `NotificationEventPolicy` row in DB).
2. If `admin.buildohub.in` is under active attack:
   - Set `ADMIN_EDGE_GATEWAY_REQUIRED="true"` in `matsrc-admin` or tighten Cloudflare Access / WAF rules to allowlist only verified staff IP/SSO sessions.

---

## 2. Secret & Credential Rotation Order
Generate replacement 32-byte secrets with `openssl rand -hex 32` (never reuse secrets across apps):

1. **`matsrc-admin`:** Rotate `NEXTAUTH_SECRET`, `ADMIN_SERVICE_SECRET`, `ADMIN_ASSERTION_SECRET`, `ADMIN_MFA_ENCRYPTION_KEY` *(note: rotating `ADMIN_MFA_ENCRYPTION_KEY` requires admins to re-enroll TOTP)*, and `GOOGLE_ADMIN_CLIENT_SECRET` in Google Cloud Console.
2. **`matsrc-api`:** Rotate `JWT_SECRET`, `ADMIN_SERVICE_SECRET`, `ADMIN_ASSERTION_SECRET`, `WEB_SERVICE_SECRET`, `WEB_ASSERTION_SECRET`, `SUPPLIER_SERVICE_SECRET`, `SUPPLIER_ASSERTION_SECRET`, `OTP_PEPPER`, `AUDIT_LOG_SALT`, and `CRON_SECRET`. Set `ALLOW_SHARED_SERVICE_SECRETS="false"`.
3. **`matsrc-web` / `matsrc-supplier`:** Sync new per-service secrets, `OTP_PEPPER`, `NEXTAUTH_SECRET`, and `TURNSTILE_SECRET_KEY`.
4. **Providers & Database:** Rotate Neon PostgreSQL credentials (`DATABASE_URL` / `DIRECT_URL`), Upstash Redis REST token, AWS SES SMTP credentials, Meta WhatsApp Cloud API access token, and trigger a fresh **Redeploy** across all four Vercel projects.

---

## 3. Evidence Preservation (`AuditLog` & Log Drains)
- `"AuditLog"` is append-only (`audit_log_append_only_trigger` + `REVOKE UPDATE, DELETE, TRUNCATE` on `matsrc_runtime`). **Never drop or disable this trigger during an incident.**
- Export relevant audit windows (`SELECT * FROM "AuditLog" WHERE "createdAt" >= '<window>' ORDER BY "createdAt" ASC;`) along with `AdminSession` history (`ipHash`, `userAgentHash`, `mfaVerifiedAt`, `revokedAt`).
- Export Vercel Log Drain archives (retained >= 180 days) and Cloudflare WAF/Access event logs matching the incident timeframe.

---

## 4. CERT-In Mandatory 6-Hour Reporting Checklist
Notify **CERT-In** (`incident@cert-in.org.in` or `https://www.cert-in.org.in` / `+91-11-24368572`) within **6 hours** of detection when applicable (unauthorized system/admin access, data breach/leak, DoS/DDoS, identity/credential compromise):

1. Time/date incident occurred and was detected (IST & UTC).
2. Affected hosts/services (`admin.buildohub.in`, `api`, `web`, `supplier`).
3. Indicator summary (`AuditLog` actions, source IP hashes, attack vector — do not transmit plaintext PII/passwords in email bodies unless encrypted per CERT-In guidance).
4. Containment & eradication actions already executed (sessions revoked, secrets rotated, edge blocks applied).
5. Primary point of contact (Security Lead / DPO phone & email) and follow-up forensic report timeline.

