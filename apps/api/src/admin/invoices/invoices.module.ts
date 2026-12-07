import { Module } from "@nestjs/common";
import { AdminModule } from "src/admin/admin.module";
import { AdminInvoicesBulkController, AdminInvoicesController } from "./invoices.controller";
import { InvoicesService } from "./invoices.service";

@Module({
  imports: [AdminModule],
  controllers: [AdminInvoicesController, AdminInvoicesBulkController],
  providers: [InvoicesService],
  exports: [InvoicesService],
})
export class InvoicesModule {}
