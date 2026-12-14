import { Global, Module } from "@nestjs/common";
import { AdminModule } from "src/admin/admin.module";
import { AdminPiiController } from "./admin-pii.controller";
import { AuditController } from "./audit.controller";
import { AuditService } from "./audit.service";

@Global()
@Module({
  imports: [AdminModule],
  controllers: [AuditController, AdminPiiController],
  providers: [AuditService],
  exports: [AuditService],
})
export class AuditModule {}
