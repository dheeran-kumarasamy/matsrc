import { Injectable } from "@nestjs/common";
import { PassportStrategy } from "@nestjs/passport";
import { ExtractJwt, Strategy } from "passport-jwt";
import { getApiJwtSecret } from "@matsrc/db";

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor() {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKeyProvider: (
        _request: unknown,
        _rawJwtToken: unknown,
        done: (err: unknown, secretOrKey?: string) => void
      ) => {
        const secret = getApiJwtSecret();
        if (!secret) {
          return done(new Error("JWT secret is not configured"));
        }
        return done(null, secret);
      },
    });
  }

  validate(payload: any) {
    return {
      userId: payload.sub,
      email: payload.email,
      role: payload.role,
      phone: payload.phone,
    };
  }
}
