import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import { AdminApprovalStatus } from "@matsrc/db";
import { getTrustedClientIp } from "@matsrc/db/lib/client-ip";
import { AdminRoles } from "src/auth/admin-roles.decorator";
import { CurrentUser } from "src/auth/current-user.decorator";
import { RoleGuard } from "src/auth/role.guard";
import { Roles } from "src/auth/roles.decorator";
import { ServiceAuthGuard } from "src/auth/service-auth.guard";
import { RequireStepUp } from "src/auth/step-up.decorator";
import { AdminApprovalsService } from "./admin-approvals.service";

@Controller("admin/approvals")
@UseGuards(ServiceAuthGuard, RoleGuard)
@Roles("ADMIN")
@AdminRoles("FINANCE", "OPS_MANAGER", "SUPER_ADMIN")
export class AdminApprovalsController {
  constructor(private readonly approvalsService: AdminApprovalsService) {}

  @Get()
  list(@Query("status") status?: AdminApprovalStatus) {
    return this.approvalsService.list(status);
  }

  @Post(":id/approve")
  @RequireStepUp(300)
  approve(@Param("id") id: string, @CurrentUser() user: any, @Req() req: any) {
    return this.approvalsService.approve(id, user.userId, {
      ip: getTrustedClientIp(req?.headers, req?.ip),
      userAgent: req?.headers?.["user-agent"] ?? null,
    });
  }

  @Post(":id/reject")
  @RequireStepUp(300)
  reject(
    @Param("id") id: string,
    @Body() body: { reason?: string },
    @CurrentUser() user: any,
    @Req() req: any
  ) {
    return this.approvalsService.reject(id, user.userId, body?.reason, {
      ip: getTrustedClientIp(req?.headers, req?.ip),
      userAgent: req?.headers?.["user-agent"] ?? null,
    });
  }
}

