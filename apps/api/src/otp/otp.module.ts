import { Global, Module } from "@nestjs/common";
import { OtpCronController, OtpInternalController } from "./otp.controller";
import { OtpService } from "./otp.service";

@Global()
@Module({
  controllers: [OtpInternalController, OtpCronController],
  providers: [OtpService],
  exports: [OtpService],
})
export class OtpModule {}

