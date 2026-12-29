import { Inject, Injectable, Logger } from "@nestjs/common";
import { createHash, randomInt, timingSafeEqual } from "crypto";
import { maskPhone, Role } from "@matsrc/db";
import { PrismaService } from "src/prisma/prisma.service";
import { WHATSAPP_SEND_PROVIDER, WhatsAppSendAdapter } from "./adapters/whatsapp-send.interface";


export type WhatsAppIdentity = {
  userId: string;
  supplierProfileId: string;
  email: string | null;
  name: string | null;
  kycStatus?: string | null;
  language: "en" | "regional";
};

/**
 * Resolves an inbound WhatsApp sender number to a verified supplier account.
 *
 * Auth model per spec:
 *  - Match inbound number against `User.whatsappNumber` (preferred) or `User.phone` for a
 *    User with role SUPPLIER that has a SupplierProfile. This is the "verified supplier
 *    phone number on file" check — no separate OTP needed if it matches.
 *  - If no match: caller (WhatsAppRouterService) sends a registration-link message and
 *    stops — no menu access is granted.
 *  - If the supplier exists but is messaging from an unregistered number, an OTP
 *    challenge (stubbed here — swap `sendOtp`/`verifyOtp` for a real SMS/WhatsApp OTP
 *    provider) must succeed before any menu access is granted.
 */
@Injectable()
export class WhatsAppAuthService {
  private readonly logger = new Logger(WhatsAppAuthService.name);

  // In-memory OTP store: phone -> { code, expiresAt, userId }. Swap for Redis/DB for
  // multi-instance deployments.
  private readonly otpStore = new Map<string, { codeHash: string; expiresAt: number; userId: string }>();
  private static readonly OTP_TTL_MS = 5 * 60 * 1000;

  private hashBotOtp(phone: string, code: string): string {
    const pepper = process.env.OTP_PEPPER?.trim() || "matsrc-bot-otp";
    return createHash("sha256").update(`${pepper}:${phone}:${code}`, "utf8").digest("hex");
  }

  constructor(
    private readonly prisma: PrismaService,
    @Inject(WHATSAPP_SEND_PROVIDER) private readonly sendAdapter: WhatsAppSendAdapter
  ) {}


  async resolveByVerifiedNumber(phone: string): Promise<WhatsAppIdentity | null> {
    const raw = phone.trim();
    const withPlus = raw.startsWith("+") ? raw : `+${raw}`;
    const withoutPlus = raw.replace(/^\+/, "");

    const user = await this.prisma.user.findFirst({
      where: {
        role: Role.SUPPLIER,
        OR: [
          { whatsappNumber: withPlus },
          { whatsappNumber: withoutPlus },
          { phone: withPlus },
          { phone: withoutPlus },
        ],
      },
      include: { supplierProfile: true },
    });

    if (!user || !user.supplierProfile) {
      return null;
    }

    return {
      userId: user.id,
      supplierProfileId: user.supplierProfile.id,
      email: user.email,
      name: user.name,
      kycStatus: user.kycStatus,
      language: "en",
    };
  }

  /**
   * Looks up a supplier account by an alternate identifier (e.g. registered email or
   * company name entered during the OTP challenge flow) so a supplier messaging from an
   * unregistered number can still be authenticated. In this stub, we look the account up
   * by the *registered* phone/whatsapp number entered by the supplier, then challenge
   * that registered number with an OTP before granting access from the new number.
   */
  async findAccountByRegisteredContact(registeredPhone: string): Promise<WhatsAppIdentity | null> {
    return this.resolveByVerifiedNumber(registeredPhone);
  }

  async sendOtp(unregisteredPhone: string, targetUserId: string): Promise<void> {
    const code = randomInt(0, 1_000_000).toString().padStart(6, "0");
    this.otpStore.set(unregisteredPhone, {
      codeHash: this.hashBotOtp(unregisteredPhone, code),
      expiresAt: Date.now() + WhatsAppAuthService.OTP_TTL_MS,
      userId: targetUserId,
    });

    try {
      await this.sendAdapter.send(unregisteredPhone, {
        kind: "template",
        name: "supplier_otp_verification",
        languageCode: "en",
        components: [
          {
            type: "body",
            parameters: [{ type: "text", text: code }],
          },
          {
            type: "button",
            sub_type: "url",
            index: 0,
            parameters: [{ type: "text", text: code }],
          },
        ],
      });
      this.logger.log(`[OTP] Sent OTP challenge to ${maskPhone(unregisteredPhone)}`);
    } catch (error) {
      this.logger.error(`[OTP] Failed to send OTP to ${maskPhone(unregisteredPhone)}`, error as Error);
      throw error;
    }
  }

  async verifyOtp(unregisteredPhone: string, submittedCode: string): Promise<WhatsAppIdentity | null> {
    const entry = this.otpStore.get(unregisteredPhone);
    if (!entry) return null;

    if (Date.now() > entry.expiresAt) {
      this.otpStore.delete(unregisteredPhone);
      return null;
    }

    const expectedBuf = Buffer.from(entry.codeHash, "hex");
    const candidateBuf = Buffer.from(this.hashBotOtp(unregisteredPhone, submittedCode.trim()), "hex");
    if (expectedBuf.length !== candidateBuf.length || !timingSafeEqual(expectedBuf, candidateBuf)) {
      return null;
    }

    this.otpStore.delete(unregisteredPhone);
    return this.resolveByUserId(entry.userId);
  }

  async resolveByUserId(userId: string): Promise<WhatsAppIdentity | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { supplierProfile: true },
    });

    if (!user || !user.supplierProfile) {
      return null;
    }

    return {
      userId: user.id,
      supplierProfileId: user.supplierProfile.id,
      email: user.email,
      name: user.name,
      kycStatus: user.kycStatus,
      language: "en",
    };
  }

  getRegistrationLink(): string {
    const baseUrl = process.env.SUPPLIER_PORTAL_URL || process.env.NEXT_PUBLIC_SUPPLIER_APP_URL || "https://supplier.buildohub.in";
    return `${baseUrl.replace(/\/$/, "")}/register`;
  }
}
