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
import { getFixedWindowCount, incrementFixedWindowCounter } from "@matsrc/db/lib/redis-rate-limit";
import { AuditService } from "src/admin/audit/audit.service";
import { PrismaService } from "src/prisma/prisma.service";
import { sendOtpEmailViaSmtp } from "./smtp-send.util";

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
  }) {
    const maskedId = maskOtpIdentifier(params.identifier);
    const idHash = hashOtpIdentifier(params.identifier, params.purpose);

    await this.auditService?.recordAudit({
      actorId: params.userId ?? "anonymous",
      action: "OTP_REQUESTED",
      entityType: "OtpChallenge",
      entityId: idHash.slice(0, 24),
      ip: params.ip ?? null,
      userAgent: params.userAgent ?? null,
      metadata: { purpose: params.purpose, channel: params.channel, identifierMasked: maskedId },
    });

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
        code: "RATE_LIMITED" as const,
        message: "Too many verification attempts. Please try again later.",
        retryAfterMs: lockCheck.timeToExpireMs,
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
      return issued;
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
          code: "DELIVERY_FAILED",
          message: "Unable to deliver OTP via email at the moment.",
        };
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

    return {
      ok: true as const,
      challengeId: issued.challengeId,
      maskedTarget: maskedId,
      expiresAt: issued.expiresAt.toISOString(),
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
  }) {
    const idHash = hashOtpIdentifier(params.identifier, params.purpose);
    const maskedId = maskOtpIdentifier(params.identifier);
    const ipTracker = (params.ip || "unknown").trim();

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
