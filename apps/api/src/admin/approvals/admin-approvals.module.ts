import { Module } from "@nestjs/common";
import { AdminApprovalsController } from "./admin-approvals.controller";
import { AdminApprovalsService } from "./admin-approvals.service";

@Module({
  controllers: [AdminApprovalsController],
  providers: [AdminApprovalsService],
  exports: [AdminApprovalsService],
})
export class AdminApprovalsModule {}

