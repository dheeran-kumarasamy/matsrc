import { Module } from "@nestjs/common";
import { AdminModule } from "src/admin/admin.module";
import { BuyersController } from "./buyers.controller";
import { BuyersService } from "./buyers.service";

@Module({
  imports: [AdminModule],
  controllers: [BuyersController],
  providers: [BuyersService],
  exports: [BuyersService],
})
export class BuyersModule {}

