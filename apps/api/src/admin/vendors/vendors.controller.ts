import { Body, Controller, Get, Param, Patch, Post, Req, UseGuards } from "@nestjs/common";
import { getTrustedClientIp } from "@matsrc/db/lib/client-ip";
import { AdminRoles } from "src/auth/admin-roles.decorator";
import { ServiceAuthGuard } from "src/auth/service-auth.guard";
import { Roles } from "src/auth/roles.decorator";
import { RoleGuard } from "src/auth/role.guard";
import { RequireStepUp } from "src/auth/step-up.decorator";
import { CurrentUser } from "src/auth/current-user.decorator";
import { VendorsService } from "./vendors.service";
import { UpdateVendorKycDto } from "./dto/update-vendor-kyc.dto";
import { CreateAdminSupplierReviewDto } from "./dto/create-admin-supplier-review.dto";

@Controller("admin/vendors")
@UseGuards(ServiceAuthGuard, RoleGuard)
@Roles("ADMIN")
@AdminRoles("KYC_REVIEWER", "OPS_MANAGER", "SUPER_ADMIN")
export class VendorsController {
  constructor(private readonly vendorsService: VendorsService) {}

  @Get()
  findAll() {
    return this.vendorsService.findAll();
  }

  @Get(":id")
  findOne(@Param("id") id: string, @CurrentUser() user: any, @Req() req: any) {
    return this.vendorsService.findOne(id, {
      userId: user?.userId,
      ip: getTrustedClientIp(req?.headers, req?.ip),
      userAgent: req?.headers?.["user-agent"] ?? null,
    });
  }

  @Get(":id/activity")
  getActivity(@Param("id") id: string) {
    return this.vendorsService.getActivity(id);
  }

  @Patch(":id/kyc")
  @RequireStepUp(300)
  updateKyc(@Param("id") id: string, @Body() dto: UpdateVendorKycDto, @CurrentUser() user: any) {
    return this.vendorsService.updateKyc(id, dto.status, user.userId, dto.note);
  }

  @Post(":id/reviews")
  createReview(@Param("id") id: string, @Body() dto: CreateAdminSupplierReviewDto, @CurrentUser() user: any) {
    return this.vendorsService.createReview(id, dto, user);
  }
}
