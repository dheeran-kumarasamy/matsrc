import { Logger } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertOtpSecretsConfigured,
  hashOtpIdentifier,
  hashOtpWithPepper,
  issueOtpChallenge,
  maskPhone,
  verifyOtpChallenge,
} from "@matsrc/db";
import { resetMemoryRateLimitStore } from "@matsrc/db/lib/redis-rate-limit";
import { AuditService } from "src/admin/audit/audit.service";
import { OtpService } from "./otp.service";
import { MockWhatsAppSendAdapter } from "src/whatsapp/adapters/mock-whatsapp-send.adapter";
import { WhatsAppAuditHelper } from "src/whatsapp/whatsapp-audit.helper";

describe("OTP Phase 1 Security Controls", () => {
  beforeEach(() => {
    resetMemoryRateLimitStore();
    vi.stubEnv("OTP_PEPPER", "0123456789abcdef0123456789abcdef");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("assertOtpSecretsConfigured fails fast in production when OTP_PEPPER is missing or weak", () => {
    expect(() =>
      assertOtpSecretsConfigured({ NODE_ENV: "production", VERCEL_ENV: "production" } as any)
    ).toThrow(/OTP_PEPPER/);

    expect(() =>
      assertOtpSecretsConfigured({
        NODE_ENV: "production",
        VERCEL_ENV: "production",
        OTP_PEPPER: "short-secret",
      } as any)
    ).toThrow(/at least 32 characters/);

    expect(() =>
      assertOtpSecretsConfigured({
        NODE_ENV: "production",
        VERCEL_ENV: "production",
        OTP_PEPPER: "0123456789abcdef0123456789abcdef",
      } as any)
    ).not.toThrow();
  });

  it("verifyOtpChallenge is strictly single-use under concurrent parallel calls", async () => {
    const row: any = {
      id: "ch-conc-1",
      purpose: "LOGIN_OTP",
      userId: "u-1",
      identifier: "+919876543210",
      identifierHash: hashOtpIdentifier("+919876543210", "LOGIN_OTP"),
      channel: "WHATSAPP",
      purchaseOrderId: null,
      otpHash: "",
      otpSalt: "",
      codeHash: "",
      expiresAt: new Date(Date.now() + 5 * 60_000),
      attempts: 0,
      maxAttempts: 5,
      usedAt: null,
      consumedAt: null,
      createdAt: new Date(),
      lastSentAt: new Date(Date.now() - 61_000),
      sendCount: 1,
    };
    row.codeHash = hashOtpWithPepper({
      purpose: "LOGIN_OTP",
      channel: "WHATSAPP",
      identifierHash: row.identifierHash,
      challengeId: row.id,
      otp: "482913",
    });

    const mockPrisma: any = {
      otpChallenge: {
        findFirst: vi.fn(async () => (row.usedAt ? null : { ...row })),
        create: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(async ({ where, data }: any) => {
          if (where.id === row.id && row.usedAt === null && row.consumedAt === null) {
            row.usedAt = data.usedAt;
            row.consumedAt = data.consumedAt;
            return { count: 1 };
          }
          return { count: 0 };
        }),
      },
      $transaction: vi.fn(async (fn: any) => fn(mockPrisma)),
    };

    const attempts = await Promise.all(
      Array.from({ length: 5 }, () =>
        verifyOtpChallenge(mockPrisma, { purpose: "LOGIN_OTP", identifier: "+919876543210" }, "482913")
      )
    );

    const successes = attempts.filter((r) => r.ok);
    expect(successes).toHaveLength(1);
    expect(attempts.filter((r) => !r.ok)).toHaveLength(4);
  });

  it("OtpService enforces 5-minute TTL, locks out after 5 wrong guesses for 15m, and avoids PII in logs/audit", async () => {
    let activeRow: any = null;
    const rows: any[] = [];
    const mockPrisma: any = {
      otpChallenge: {
        findFirst: vi.fn(async () => (activeRow && !activeRow.usedAt ? { ...activeRow } : null)),
        create: vi.fn(async ({ data }: any) => {
          activeRow = { id: `ch-${rows.length + 1}`, ...data, attempts: 0, usedAt: null, consumedAt: null };
          rows.push(activeRow);
          return activeRow;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          if (activeRow && activeRow.id === where.id) Object.assign(activeRow, data);
          return activeRow;
        }),
        updateMany: vi.fn(async ({ where, data }: any) => {
          if (!activeRow || (where.id && activeRow.id !== where.id)) return { count: 0 };
          if (where.usedAt === null && activeRow.usedAt !== null) return { count: 0 };
          if (data.attempts?.increment) {
            activeRow.attempts += data.attempts.increment;
          } else {
            Object.assign(activeRow, data);
          }
          return { count: 1 };
        }),
      },
      $transaction: vi.fn(async (fn: any) => fn(mockPrisma)),
    };
    const auditService = { recordAudit: vi.fn().mockResolvedValue(undefined) };

    const issued = await issueOtpChallenge(
      mockPrisma,
      { purpose: "LOGIN_OTP", identifier: "+919876543210", userId: "u-1" },
      { channel: "WHATSAPP", provider: "meta-cloud-api" }
    );
    expect(issued.ok).toBe(true);
    if (issued.ok) {
      const ttlMs = issued.expiresAt.getTime() - Date.now();
      expect(ttlMs).toBeGreaterThan(4.5 * 60_000);
      expect(ttlMs).toBeLessThanOrEqual(5 * 60_000 + 1_000);
    }

    const otpService = new OtpService(mockPrisma, auditService as any);

    // 5 failed guesses trigger OTP_LOCKED + 15m Redis lockout
    for (let i = 0; i < 5; i += 1) {
      const res = await otpService.verifyOtp({
        purpose: "LOGIN_OTP" as any,
        identifier: "+919876543210",
        otp: "000000",
        ip: "198.51.100.10",
      });
      expect(res).toEqual({
        ok: false,
        status: 401,
        code: "INVALID_OTP",
        message: "Invalid or expired verification code.",
      });
    }

    // Subsequent sendOtp is blocked while locked out for 15 minutes
    const blockedSend = await otpService.sendOtp({
      purpose: "LOGIN_OTP" as any,
      channel: "whatsapp",
      identifier: "+919876543210",
      ip: "198.51.100.10",
    });
    expect(blockedSend.ok).toBe(false);
    if (!blockedSend.ok) expect(blockedSend.code).toBe("RATE_LIMITED");

    // Audit metadata never leaks raw phone numbers or plaintext OTPs
    const serializedAudits = JSON.stringify(auditService.recordAudit.mock.calls);
    expect(serializedAudits).not.toContain("+919876543210");
    if (issued.ok) {
      expect(serializedAudits).not.toContain(issued.otp);
    }
    expect(serializedAudits).toContain(maskPhone("+919876543210"));
  });

  it("MockWhatsAppSendAdapter and WhatsAppAuditHelper never log raw phone numbers or message bodies", async () => {
    const logSpy = vi.spyOn(Logger.prototype, "log").mockImplementation(() => {});
    const adapter = new MockWhatsAppSendAdapter();
    await adapter.send("+919876543210", { kind: "text", body: "Your OTP is 778899" });

    expect(logSpy).toHaveBeenCalledTimes(1);
    const loggedText = String(logSpy.mock.calls[0][0]);
    expect(loggedText).not.toContain("+919876543210");
    expect(loggedText).not.toContain("778899");
    expect(loggedText).toContain("redacted");

    const auditCreate = vi.fn().mockResolvedValue({});
    const auditHelper = new WhatsAppAuditHelper({ auditLog: { create: auditCreate } } as any);
    await auditHelper.recordDeliveryStatus({
      actorId: "system",
      messageId: "wamid.1",
      status: "delivered",
      recipientPhone: "+919876543210",
    });

    const auditPayload = JSON.stringify(auditCreate.mock.calls[0][0]);
    expect(auditPayload).not.toContain("+919876543210");
    expect(auditPayload).toContain("recipientPhoneHash");
  });

  it("PR 8: OtpService blocks non-+91 country codes and avoids provider calls for unknown/unverified LOGIN_OTP", async () => {
    vi.stubEnv("OTP_ENUMERATION_PARITY", "true");
    const createFn = vi.fn();
    const mockPrisma: any = {
      otpChallenge: {
        findFirst: vi.fn(),
        create: createFn,
        update: vi.fn(),
        updateMany: vi.fn(),
      },
      $transaction: vi.fn(),
    };
    const auditService = { recordAudit: vi.fn().mockResolvedValue(undefined) };
    const otpService = new OtpService(mockPrisma, auditService as any);

    const intl = await otpService.sendOtp({
      purpose: "LOGIN_OTP" as any,
      channel: "whatsapp",
      identifier: "+14155550100",
      ip: "198.51.100.3",
    });
    expect(intl).toMatchObject({ ok: false, status: 400, code: "UNSUPPORTED_COUNTRY" });
    expect(createFn).not.toHaveBeenCalled();

    const unknownLogin = await otpService.sendOtp({
      purpose: "LOGIN_OTP" as any,
      channel: "whatsapp",
      identifier: "+919876543210",
      ip: "198.51.100.4",
      intent: "login",
      knownUser: false,
    });
    expect(unknownLogin).toMatchObject({
      ok: true,
      challengeId: null,
      maskedTarget: null,
      message: "If this contact is eligible, a verification code has been sent.",
    });
    expect(createFn).not.toHaveBeenCalled();

    const unverifiedEmail = await otpService.sendOtp({
      purpose: "LOGIN_OTP" as any,
      channel: "email",
      identifier: "unverified@example.com",
      ip: "198.51.100.5",
      intent: "login",
      knownUser: true,
      emailVerified: false,
    });
    expect(unverifiedEmail).toMatchObject({
      ok: true,
      challengeId: null,
      maskedTarget: null,
      message: "If this contact is eligible, a verification code has been sent.",
    });
    expect(createFn).not.toHaveBeenCalled();
  });

  it("PR 8 (WS1.10): AuditService triggers security alerts on login failure spikes and bulk KYC views", async () => {
    const alertSpy = vi.fn(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", alertSpy);
    vi.stubEnv("SECURITY_ALERT_WEBHOOK_URL", "https://alerts.example.test/hook");

    const prisma: any = {
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const audit = new AuditService(prisma);

    for (let i = 0; i < 10; i += 1) {
      await audit.recordAudit({
        actorId: "admin-1",
        action: "ADMIN_LOGIN_FAILED",
        entityType: "User",
        entityId: "admin-1",
        ip: "198.51.100.99",
      });
    }
    expect(alertSpy).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 15; i += 1) {
      await audit.recordAudit({
        actorId: "reviewer-1",
        action: "ADMIN_PII_REVEALED",
        entityType: "User",
        entityId: `vendor-${i}`,
        ip: "198.51.100.55",
      });
    }
    expect(alertSpy).toHaveBeenCalledTimes(2);
  });
});

