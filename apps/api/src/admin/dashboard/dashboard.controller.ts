import { Controller, Get, UseGuards } from "@nestjs/common";
import { ServiceAuthGuard } from "src/auth/service-auth.guard";
import { Roles } from "src/auth/roles.decorator";
import { RoleGuard } from "src/auth/role.guard";
import { AdminDashboardService } from "./dashboard.service";

@Controller("admin/dashboard")
@UseGuards(ServiceAuthGuard, RoleGuard)
@Roles("ADMIN")
export class AdminDashboardController {
  constructor(private readonly dashboardService: AdminDashboardService) {}

  @Get()
  getSummary() {
    return this.dashboardService.getSummary();
  }
}
