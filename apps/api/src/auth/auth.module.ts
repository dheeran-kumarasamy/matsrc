import { Module, OnModuleInit } from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { assertApiAuthSecretsConfigured, getApiJwtSecret, isProductionRuntime } from "@matsrc/db";
import { AuthService } from "./auth.service";
import { JwtStrategy } from "./jwt.strategy";
import { ServiceAuthGuard } from "./service-auth.guard";

@Module({
  imports: [
    PassportModule,
    JwtModule.registerAsync({
      useFactory: () => {
        const secret = getApiJwtSecret();
        if (!secret && isProductionRuntime()) {
          throw new Error("Refusing to start in production: NEXTAUTH_SECRET or JWT_SECRET must be set");
        }
        return {
          secret: secret ?? undefined,
          signOptions: { expiresIn: "7d" },
        };
      },
    }),
  ],
  providers: [AuthService, JwtStrategy, ServiceAuthGuard],
  exports: [AuthService, ServiceAuthGuard],
})
export class AuthModule implements OnModuleInit {
  onModuleInit(): void {
    assertApiAuthSecretsConfigured();
  }
}
