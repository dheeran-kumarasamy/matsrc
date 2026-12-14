import { Body, Controller, Get, Param, Patch, Req, UseGuards } from "@nestjs/common";
import { getTrustedClientIp } from "@matsrc/db/lib/client-ip";
import { AdminRoles } from "src/auth/admin-roles.decorator";
import { ServiceAuthGuard } from "src/auth/service-auth.guard";
import { Roles } from "src/auth/roles.decorator";
import { RoleGuard } from "src/auth/role.guard";
import { RequireStepUp } from "src/auth/step-up.decorator";
import { CurrentUser } from "src/auth/current-user.decorator";
import { KycService } from "./kyc.service";
import { ReviewKycDocumentDto } from "./dto/review-kyc-document.dto";

@Controller("admin/kyc")
@UseGuards(ServiceAuthGuard, RoleGuard)
@Roles("ADMIN")
@AdminRoles("KYC_REVIEWER", "OPS_MANAGER", "SUPER_ADMIN")
export class KycController {
  constructor(private readonly kycService: KycService) {}

  @Get()
  findAllPending(@CurrentUser() user: any, @Req() req: any) {
    return this.kycService.findAllPending({
      userId: user?.userId,
      ip: getTrustedClientIp(req?.headers, req?.ip),
      userAgent: req?.headers?.["user-agent"] ?? null,
    });
  }

  @Patch(":documentId")
  @RequireStepUp(300)
  review(
    @Param("documentId") documentId: string,
    @Body() dto: ReviewKycDocumentDto,
    @CurrentUser() user: any,
    @Req() req: any
  ) {
    return this.kycService.review(documentId, dto.verified, user.userId, dto.note, {
      ip: getTrustedClientIp(req?.headers, req?.ip),
      userAgent: req?.headers?.["user-agent"] ?? null,
    });
  }
}
