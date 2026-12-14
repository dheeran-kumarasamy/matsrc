import {
  Injectable,
  OnModuleInit,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  assertOtpSecretsConfigured,
  hashOtpIdentifier,
  issueOtpChallenge,
  maskOtpIdentifier,
  notifyLoginOtpWhatsApp,
  OtpChannel,
  OtpDeliveryStatus,
  OtpPurpose,
  recordOtpDeliveryAttempt,
  verifyOtpChallenge,
} from "@matsrc/db";
import {
  checkAndRecordOtpDeviceIp,
  clearOtpCooldown,
  enforceOtpSendAbuseGuards,
  ensureConstantResponseFloor,
  isAllowedOtpPhoneCountry,
  isOtpEnumerationParityEnabled,
  verifyTurnstileToken,
} from "@matsrc/db/lib/otp-abuse-guards";
import { getFixedWindowCount, incrementFixedWindowCounter } from "@matsrc/db/lib/redis-rate-limit";
import { AuditService } from "src/admin/audit/audit.service";
import { PrismaService } from "src/prisma/prisma.service";
import { sendOtpEmailViaSmtp, sendPlainTextEmailViaSmtp } from "./smtp-send.util";

const ONE_HOUR_MS = 60 * 60 * 1000;
const LOCKOUT_15M_MS = 15 * 60 * 1000;
const CLEANUP_RETENTION_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class OtpService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService
  ) {}

  onModuleInit(): void {
    if (process.env.OTP_V2_CENTRALIZED_ENGINE === "true") {
      assertOtpSecretsConfigured();
    }
  }

  private getVerifyIdentifierLimit1h(): number {
    const val = Number(process.env.OTP_VERIFY_LIMIT_IDENTIFIER_1H || 15);
    return Number.isFinite(val) && val > 0 ? val : 15;
  }

  private getVerifyIpLimit1h(): number {
    const val = Number(process.env.OTP_VERIFY_LIMIT_IP_1H || 50);
    return Number.isFinite(val) && val > 0 ? val : 50;
  }

  async sendOtp(params: {
    purpose: OtpPurpose;
    channel: "whatsapp" | "email";
    identifier: string;
    deliveryTarget?: string | null;
    userId?: string | null;
    purchaseOrderId?: string | null;
    ip?: string | null;
    userAgent?: string | null;
    deviceIdHash?: string | null;
    turnstileToken?: string | null;
    hostname?: string | null;
    intent?: "login" | "signup";
    knownUser?: boolean | null;
    emailVerified?: boolean | null;
    alertEmail?: string | null;
  }) {
    const startedAt = Date.now();
    const maskedId = maskOtpIdentifier(params.identifier);
    const idHash = hashOtpIdentifier(params.identifier, params.purpose);
    const parityEnabled = isOtpEnumerationParityEnabled();
    const accountKey = params.userId ? `uid:${params.userId}` : `id:${idHash}`;

    await this.auditService?.recordAudit({
      actorId: params.userId ?? "anonymous",
      action: "OTP_REQUESTED",
      entityType: "OtpChallenge",
      entityId: idHash.slice(0, 24),
      ip: params.ip ?? null,
      userAgent: params.userAgent ?? null,
      metadata: {
        purpose: params.purpose,
        channel: params.channel,
        intent: params.intent ?? "login",
        identifierMasked: maskedId,
      },
    });

    const turnstile = await verifyTurnstileToken({
      token: params.turnstileToken,
      remoteIp: params.ip,
      expectedAction: "send_otp",
      expectedHostname: params.hostname,
    });
    if (!turnstile.ok) {
      await this.auditService?.recordAudit({
        actorId: params.userId ?? "anonymous",
        action: "OTP_BOT_CHALLENGE_FAILED",
        entityType: "OtpChallenge",
        entityId: idHash.slice(0, 24),
        ip: params.ip ?? null,
        userAgent: params.userAgent ?? null,
        metadata: { purpose: params.purpose, channel: params.channel, code: turnstile.code },
      });
      return {
        ok: false as const,
        status: turnstile.status,
        code: turnstile.code,
        message: turnstile.message,
      };
    }

    if (params.channel === "whatsapp") {
      const countryCheck = isAllowedOtpPhoneCountry(params.identifier);
      if (!countryCheck.allowed) {
        await this.auditService?.recordAudit({
          actorId: params.userId ?? "anonymous",
          action: "OTP_COUNTRY_BLOCKED",
          entityType: "OtpChallenge",
          entityId: idHash.slice(0, 24),
          ip: params.ip ?? null,
          userAgent: params.userAgent ?? null,
          metadata: { purpose: params.purpose, channel: params.channel, identifierMasked: maskedId },
        });
        return {
          ok: false as const,
          status: 400,
          code: "UNSUPPORTED_COUNTRY" as const,
          message: "Verification is currently supported only for approved country codes.",
        };
      }
    }

    const lockCheck = await getFixedWindowCount(
      `otp:locked:${params.purpose}:${idHash}`,
      process.env,
      { failClosedOnOutage: true }
    );
    if (lockCheck.unavailable) {
      throw new ServiceUnavailableException("Verification service temporarily unavailable.");
    }
    if (lockCheck.totalHits > 0) {
      await this.auditService?.recordAudit({
        actorId: params.userId ?? "anonymous",
        action: "OTP_RATE_LIMITED",
        entityType: "OtpChallenge",
        entityId: idHash.slice(0, 24),
        ip: params.ip ?? null,
        userAgent: params.userAgent ?? null,
        metadata: { purpose: params.purpose, channel: params.channel, code: "LOCKED" },
      });
      return {
        ok: false as const,
        status: 429,
        code: "RATE_LIMITED" as const,
        message: "Too many verification attempts. Please try again later.",
        retryAfterMs: lockCheck.timeToExpireMs,
      };
    }

    const sendGuard = await enforceOtpSendAbuseGuards({
      accountKey,
      ip: params.ip,
      deviceIdHash: params.deviceIdHash,
      intent: params.intent ?? "login",
    });
    if (!sendGuard.ok) {
      await this.auditService?.recordAudit({
        actorId: params.userId ?? "anonymous",
        action: sendGuard.code === "OTP_CIRCUIT_OPEN" || sendGuard.code === "OTP_DAILY_CAP_REACHED" ? "OTP_CIRCUIT_OPEN" : "OTP_RATE_LIMITED",
        entityType: "OtpChallenge",
        entityId: idHash.slice(0, 24),
        ip: params.ip ?? null,
        userAgent: params.userAgent ?? null,
        metadata: { purpose: params.purpose, channel: params.channel, code: sendGuard.code },
      });
      if (sendGuard.status === 503) {
        throw new ServiceUnavailableException(sendGuard.message);
      }
      return {
        ok: false as const,
        status: sendGuard.status,
        code: sendGuard.code,
        message: sendGuard.message,
        retryAfterMs: sendGuard.retryAfterMs,
      };
    }

    const isUnknownLogin =
      parityEnabled &&
      params.purpose === OtpPurpose.LOGIN_OTP &&
      params.intent !== "signup" &&
      params.knownUser === false;
    const isUnverifiedEmailLogin =
      parityEnabled &&
      params.purpose === OtpPurpose.LOGIN_OTP &&
      params.channel === "email" &&
      params.emailVerified === false;

    if (isUnknownLogin || isUnverifiedEmailLogin) {
      await ensureConstantResponseFloor(startedAt, 180, 120);
      return {
        ok: true as const,
        challengeId: null,
        maskedTarget: null,
        expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
        message: "If this contact is eligible, a verification code has been sent.",
      };
    }

    const issued = await issueOtpChallenge(
      this.prisma as any,
      {
        purpose: params.purpose,
        identifier: params.identifier,
        userId: params.userId ?? null,
        purchaseOrderId: params.purchaseOrderId ?? null,
      },
      {
        channel: params.channel === "whatsapp" ? OtpChannel.WHATSAPP : OtpChannel.EMAIL,
        provider: params.channel === "whatsapp" ? "meta-cloud-api" : "ses-smtp",
      }
    );

    if (!issued.ok) {
      await this.auditService?.recordAudit({
        actorId: params.userId ?? "anonymous",
        action: "OTP_RATE_LIMITED",
        entityType: "OtpChallenge",
        entityId: idHash.slice(0, 24),
        ip: params.ip ?? null,
        userAgent: params.userAgent ?? null,
        metadata: { purpose: params.purpose, channel: params.channel, code: issued.code },
      });
      return { ...issued, status: 429 };
    }

    const target = (params.deliveryTarget || params.identifier).trim();
    if (params.channel === "whatsapp") {
      const waResult = await notifyLoginOtpWhatsApp(this.prisma as any, {
        challengeId: issued.challengeId,
        phone: target,
        otp: issued.otp,
      });

      await recordOtpDeliveryAttempt(this.prisma as any, issued.challengeId, {
        channel: OtpChannel.WHATSAPP,
        provider: "meta-cloud-api",
        status: waResult.success
          ? OtpDeliveryStatus.SENT
          : waResult.reason === "TEMPLATE_DISABLED" || waResult.reason === "TEMPLATE_NOT_FOUND"
            ? OtpDeliveryStatus.NOT_CONFIGURED
            : OtpDeliveryStatus.FAILED,
        providerMessageId: waResult.success ? waResult.externalId : null,
        error: waResult.success ? null : waResult.reason,
      });

      if (!waResult.success) {
        return {
          ok: false as const,
          status: 503,
          code: "DELIVERY_FAILED",
          message: "Unable to deliver OTP via WhatsApp at the moment.",
        };
      }
    } else {
      const emailResult = await sendOtpEmailViaSmtp(target, issued.otp);
      await recordOtpDeliveryAttempt(this.prisma as any, issued.challengeId, {
        channel: OtpChannel.EMAIL,
        provider: "ses-smtp",
        status: emailResult.ok ? OtpDeliveryStatus.SENT : OtpDeliveryStatus.FAILED,
        error: emailResult.ok ? null : emailResult.error,
      });

      if (!emailResult.ok) {
        return {
          ok: false as const,
          status: 503,
          code: "DELIVERY_FAILED",
          message: "Unable to deliver OTP via email at the moment.",
        };
      }
    }

    if (params.userId && params.alertEmail) {
      const { isNewIp } = await checkAndRecordOtpDeviceIp({ accountKey, ip: params.ip });
      if (isNewIp) {
        await sendPlainTextEmailViaSmtp({
          toEmail: params.alertEmail,
          subject: "New sign-in verification requested on BuildOHub",
          lines: [
            "A new login verification code was requested for your BuildOHub account from an unfamiliar network or device.",
            "If this was not you, do not share any OTP and contact BuildOHub support immediately.",
          ],
        }).catch(() => {});
      }
    }

    await this.auditService?.recordAudit({
      actorId: params.userId ?? "anonymous",
      action: "OTP_SENT",
      entityType: "OtpChallenge",
      entityId: issued.challengeId,
      ip: params.ip ?? null,
      userAgent: params.userAgent ?? null,
      metadata: { purpose: params.purpose, channel: params.channel, identifierMasked: maskedId },
    });

    if (parityEnabled) {
      await ensureConstantResponseFloor(startedAt, 180, 120);
    }

    return {
      ok: true as const,
      challengeId: issued.challengeId,
      maskedTarget: parityEnabled ? null : maskedId,
      expiresAt: issued.expiresAt.toISOString(),
      message: parityEnabled ? "If this contact is eligible, a verification code has been sent." : undefined,
    };
  }

  async verifyOtp(params: {
    purpose: OtpPurpose;
    identifier: string;
    otp: string;
    userId?: string | null;
    purchaseOrderId?: string | null;
    ip?: string | null;
    userAgent?: string | null;
    turnstileToken?: string | null;
    hostname?: string | null;
  }) {
    const startedAt = Date.now();
    const idHash = hashOtpIdentifier(params.identifier, params.purpose);
    const maskedId = maskOtpIdentifier(params.identifier);
    const ipTracker = (params.ip || "unknown").trim();

    const turnstile = await verifyTurnstileToken({
      token: params.turnstileToken,
      remoteIp: params.ip,
      expectedAction: "verify_otp",
      expectedHostname: params.hostname,
    });
    if (!turnstile.ok) {
      return {
        ok: false as const,
        status: turnstile.status,
        code: turnstile.code,
        message: turnstile.message,
      };
    }

    const [idLimit, ipLimit] = await Promise.all([
      incrementFixedWindowCounter(`otp:vlimit:id:${params.purpose}:${idHash}`, ONE_HOUR_MS, process.env, {
        failClosedOnOutage: true,
      }),
      incrementFixedWindowCounter(`otp:vlimit:ip:${ipTracker}`, ONE_HOUR_MS, process.env, {
        failClosedOnOutage: true,
      }),
    ]);

    if (idLimit.unavailable || ipLimit.unavailable) {
      throw new ServiceUnavailableException("Verification service temporarily unavailable.");
    }

    if (
      idLimit.totalHits > this.getVerifyIdentifierLimit1h() ||
      ipLimit.totalHits > this.getVerifyIpLimit1h()
    ) {
      await this.auditService?.recordAudit({
        actorId: params.userId ?? "anonymous",
        action: "OTP_RATE_LIMITED",
        entityType: "OtpChallenge",
        entityId: idHash.slice(0, 24),
        ip: params.ip ?? null,
        userAgent: params.userAgent ?? null,
        metadata: { purpose: params.purpose, stage: "verify", identifierMasked: maskedId },
      });
      return {
        ok: false as const,
        status: 429,
        code: "RATE_LIMITED",
        message: "Too many verification attempts. Please try again later.",
      };
    }

    const lockedProbe = await getFixedWindowCount(
      `otp:locked:${params.purpose}:${idHash}`,
      process.env,
      { failClosedOnOutage: true }
    );
    if (lockedProbe.unavailable) {
      throw new ServiceUnavailableException("Verification service temporarily unavailable.");
    }
    if (lockedProbe.totalHits > 0) {
      await this.auditService?.recordAudit({
        actorId: params.userId ?? "anonymous",
        action: "OTP_LOCKED",
        entityType: "OtpChallenge",
        entityId: idHash.slice(0, 24),
        ip: params.ip ?? null,
        userAgent: params.userAgent ?? null,
        metadata: { purpose: params.purpose, identifierMasked: maskedId },
      });
      if (isOtpEnumerationParityEnabled()) {
        await ensureConstantResponseFloor(startedAt, 180, 120);
      }
      return {
        ok: false as const,
        status: 401,
        code: "INVALID_OTP",
        message: "Invalid or expired verification code.",
      };
    }

    const result = await verifyOtpChallenge(
      this.prisma as any,
      {
        purpose: params.purpose,
        identifier: params.identifier,
        userId: params.userId ?? null,
        purchaseOrderId: params.purchaseOrderId ?? null,
      },
      params.otp
    );

    if (!result.ok) {
      if (result.lockedNow) {
        await incrementFixedWindowCounter(`otp:locked:${params.purpose}:${idHash}`, LOCKOUT_15M_MS, process.env, {
          failClosedOnOutage: false,
        });
      }
      await this.auditService?.recordAudit({
        actorId: params.userId ?? "anonymous",
        action: result.lockedNow ? "OTP_LOCKED" : "OTP_FAILED",
        entityType: "OtpChallenge",
        entityId: idHash.slice(0, 24),
        ip: params.ip ?? null,
        userAgent: params.userAgent ?? null,
        metadata: { purpose: params.purpose, identifierMasked: maskedId },
      });
      if (isOtpEnumerationParityEnabled()) {
        await ensureConstantResponseFloor(startedAt, 180, 120);
      }
      return {
        ok: false as const,
        status: 401,
        code: "INVALID_OTP",
        message: "Invalid or expired verification code.",
      };
    }

    await this.auditService?.recordAudit({
      actorId: result.userId ?? params.userId ?? "anonymous",
      action: "OTP_VERIFIED",
      entityType: "OtpChallenge",
      entityId: result.challengeId ?? idHash.slice(0, 24),
      ip: params.ip ?? null,
      userAgent: params.userAgent ?? null,
      metadata: { purpose: params.purpose, identifierMasked: maskedId },
    });

    await Promise.all([
      clearOtpCooldown(`id:${idHash}`),
      ...(result.userId ? [clearOtpCooldown(`uid:${result.userId}`)] : []),
    ]);

    if (isOtpEnumerationParityEnabled()) {
      await ensureConstantResponseFloor(startedAt, 180, 120);
    }

    return {
      ok: true as const,
      userId: result.userId,
      identifier: result.identifier,
    };
  }

  async cleanupExpiredChallenges(): Promise<{ deleted: number }> {
    const cutoff = new Date(Date.now() - CLEANUP_RETENTION_MS);
    let totalDeleted = 0;

    // Delete in bounded batches of 1000 rows so cleanup stays lock-safe.
    for (let i = 0; i < 20; i += 1) {
      const batch = await this.prisma.otpChallenge.findMany({
        where: { expiresAt: { lt: cutoff } },
        select: { id: true },
        take: 1000,
      });
      if (batch.length === 0) break;
      const res = await this.prisma.otpChallenge.deleteMany({
        where: { id: { in: batch.map((b) => b.id) } },
      });
      totalDeleted += res.count;
      if (batch.length < 1000) break;
    }

    return { deleted: totalDeleted };
  }
}
