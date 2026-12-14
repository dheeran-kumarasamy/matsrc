import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import { timingSafeEqual } from "crypto";
import { OtpPurpose } from "@matsrc/db";
import { getTrustedClientIp } from "@matsrc/db/lib/client-ip";
import { Public } from "src/auth/public.decorator";
import { RoleGuard } from "src/auth/role.guard";
import { Roles } from "src/auth/roles.decorator";
import { ServiceAuthGuard } from "src/auth/service-auth.guard";
import { OtpService } from "./otp.service";

@Controller("internal/otp")
@UseGuards(ServiceAuthGuard, RoleGuard)
@Roles("BUILDER", "SUPPLIER", "ADMIN")
export class OtpInternalController {
  constructor(private readonly otpService: OtpService) {}

  @Post("send")
  @HttpCode(HttpStatus.OK)
  async send(
    @Body()
    body: {
      purpose: OtpPurpose;
      channel: "whatsapp" | "email";
      identifier: string;
      deliveryTarget?: string | null;
      userId?: string | null;
      purchaseOrderId?: string | null;
      clientIp?: string | null;
      deviceIdHash?: string | null;
      turnstileToken?: string | null;
      hostname?: string | null;
      intent?: "login" | "signup";
      knownUser?: boolean | null;
      emailVerified?: boolean | null;
      alertEmail?: string | null;
    },
    @Req() req: any,
    @Res({ passthrough: true }) res: Response
  ) {
    const result = await this.otpService.sendOtp({
      ...body,
      ip: body.clientIp?.trim() || getTrustedClientIp(req?.headers, req?.ip),
      userAgent: typeof req?.headers?.["user-agent"] === "string" ? req.headers["user-agent"] : null,
    });
    if (!result.ok && "status" in result && typeof result.status === "number") {
      res.status(result.status);
    }
    return result;
  }

  @Post("verify")
  @HttpCode(HttpStatus.OK)
  async verify(
    @Body()
    body: {
      purpose: OtpPurpose;
      identifier: string;
      otp: string;
      userId?: string | null;
      purchaseOrderId?: string | null;
      clientIp?: string | null;
      turnstileToken?: string | null;
      hostname?: string | null;
    },
    @Req() req: any,
    @Res({ passthrough: true }) res: Response
  ) {
    const result = await this.otpService.verifyOtp({
      ...body,
      ip: body.clientIp?.trim() || getTrustedClientIp(req?.headers, req?.ip),
      userAgent: typeof req?.headers?.["user-agent"] === "string" ? req.headers["user-agent"] : null,
    });
    if (!result.ok && "status" in result && typeof result.status === "number") {
      res.status(result.status);
    }
    return result;
  }
}

@Controller("otp/cron")
@UseGuards(ServiceAuthGuard, RoleGuard)
export class OtpCronController {
  constructor(private readonly otpService: OtpService) {}

  @Public()
  @Post("cleanup")
  @HttpCode(HttpStatus.OK)
  async cleanup(@Headers("authorization") authHeader?: string) {
    const expected = process.env.CRON_SECRET?.trim();
    const provided = (authHeader || "").replace(/^Bearer\s+/i, "").trim();
    if (!expected || !provided) {
      throw new UnauthorizedException("Invalid cron authorization");
    }
    const a = Buffer.from(provided, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new UnauthorizedException("Invalid cron authorization");
    }
    return this.otpService.cleanupExpiredChallenges();
  }
}

