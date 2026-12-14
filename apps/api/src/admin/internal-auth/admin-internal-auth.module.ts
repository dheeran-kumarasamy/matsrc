import { Module } from "@nestjs/common";
import { AdminInternalAuthController } from "./admin-internal-auth.controller";
import { AdminInternalAuthService } from "./admin-internal-auth.service";

@Module({
  controllers: [AdminInternalAuthController],
  providers: [AdminInternalAuthService],
  exports: [AdminInternalAuthService],
})
export class AdminInternalAuthModule {}

