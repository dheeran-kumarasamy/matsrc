import { Body, Controller, Get, Param, Patch, Post, Req, UseGuards } from "@nestjs/common";
import { Role } from "@matsrc/db";
import { getTrustedClientIp } from "@matsrc/db/lib/client-ip";
import { AdminRoles } from "src/auth/admin-roles.decorator";
import { CurrentUser } from "src/auth/current-user.decorator";
import { ServiceAuthGuard } from "src/auth/service-auth.guard";
import { Roles } from "src/auth/roles.decorator";
import { RoleGuard } from "src/auth/role.guard";
import { RequireStepUp } from "src/auth/step-up.decorator";
import { BuyersService } from "./buyers.service";
import { UpdateBuyerCreditTermsDto } from "./dto/update-buyer-credit-terms.dto";
import { CreateBuyerBehaviorReviewDto } from "./dto/create-buyer-behavior-review.dto";

@Controller("admin/buyers")
@UseGuards(ServiceAuthGuard, RoleGuard)
@Roles(Role.ADMIN, Role.SUPER_ADMIN)
@AdminRoles("FINANCE", "SUPPORT", "OPS_MANAGER", "SUPER_ADMIN")
export class BuyersController {
  constructor(private readonly buyersService: BuyersService) {}

  @Get()
  async findAll() {
    return this.buyersService.findAll();
  }

  @Get(":id")
  async findOne(@Param("id") id: string, @CurrentUser() user: any, @Req() req: any) {
    return this.buyersService.findOne(id, {
      userId: user?.userId,
      ip: getTrustedClientIp(req?.headers, req?.ip),
      userAgent: req?.headers?.["user-agent"] ?? null,
    });
  }

  @Patch(":id/credit-terms")
  @RequireStepUp(300)
  @AdminRoles("FINANCE", "OPS_MANAGER", "SUPER_ADMIN")
  async updateCreditTerms(
    @Param("id") id: string,
    @Body() dto: UpdateBuyerCreditTermsDto,
    @CurrentUser() user: any,
    @Req() req: any
  ) {
    return this.buyersService.updateCreditTerms(id, dto.paymentDueDays, {
      userId: user?.userId,
      ip: getTrustedClientIp(req?.headers, req?.ip),
      userAgent: req?.headers?.["user-agent"] ?? null,
    });
  }

  @Post(":id/reviews")
  async createReview(
    @Param("id") id: string,
    @Body() dto: CreateBuyerBehaviorReviewDto,
    @CurrentUser() user: any
  ) {
    return this.buyersService.createReview(id, dto, user);
  }
}

