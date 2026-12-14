import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import { CurrentUser } from "src/auth/current-user.decorator";
import { RoleGuard } from "src/auth/role.guard";
import { Roles } from "src/auth/roles.decorator";
import { ServiceAuthGuard } from "src/auth/service-auth.guard";
import { RequireStepUp } from "src/auth/step-up.decorator";
import { AdminInternalAuthService } from "./admin-internal-auth.service";

@Controller("admin/internal-auth")
@UseGuards(ServiceAuthGuard, RoleGuard)
@Roles("ADMIN")
export class AdminInternalAuthController {
  constructor(private readonly service: AdminInternalAuthService) {}

  @Post("verify-credentials")
  verifyCredentials(@Body() body: { email?: string; password?: string }) {
    return this.service.verifyCredentials(body?.email || "", body?.password || "");
  }

  @Post("google-lookup")
  googleLookup(@Body() body: { email?: string }) {
    return this.service.googleLookup(body?.email || "");
  }

  @Post("refresh-user")
  refreshUser(@Body() body: { userId?: string; email?: string }) {
    return this.service.refreshUser(body || {});
  }

  @Post("sessions/create")
  createSession(@Body() body: any) {
    return this.service.createSession(body);
  }

  @Post("sessions/validate-touch")
  validateTouchSession(@Body() body: { sessionId?: string | null; now?: number }) {
    return this.service.validateAndTouchSession(body?.sessionId, body?.now);
  }

  @Post("sessions/rotate")
  rotateSession(@Body() body: { oldSessionId?: string | null; userId: string; reason: string; now?: number }) {
    return this.service.rotateSession(body);
  }

  @Post("sessions/revoke")
  revokeSession(@Body() body: { sessionId?: string | null; reason: string; now?: number }) {
    return this.service.revokeSession(body?.sessionId, body?.reason || "USER_LOGOUT", body?.now);
  }

  @Post("sessions/revoke-all")
  revokeAllSessions(@Body() body: { userId: string; reason: string; now?: number }) {
    return this.service.revokeAllSessions(body.userId, body.reason || "REVOKED", body.now);
  }

  @Get("access-overview")
  @Roles("SUPER_ADMIN")
  getAccessOverview() {
    return this.service.getAccessOverview();
  }

  @Patch("access/:userId")
  @Roles("SUPER_ADMIN")
  @RequireStepUp(300)
  updateAccess(
    @Param("userId") userId: string,
    @Body() body: { menus?: string[]; adminRoles?: string[] },
    @CurrentUser() actor: any
  ) {
    return this.service.updateAccess({
      actorEmail: actor.email,
      targetUserId: userId,
      menus: body?.menus ?? [],
      adminRoles: body?.adminRoles,
    });
  }

  @Post("invites")
  @Roles("SUPER_ADMIN")
  @RequireStepUp(300)
  createInvite(
    @Body() body: { name?: string; email?: string; menus?: string[]; baseUrl?: string },
    @CurrentUser() actor: any
  ) {
    return this.service.createInvite({
      actorEmail: actor.email,
      name: body?.name || "",
      email: body?.email || "",
      menus: body?.menus,
      baseUrl: body?.baseUrl,
    });
  }

  @Delete("invites/:inviteId")
  @Roles("SUPER_ADMIN")
  @RequireStepUp(300)
  revokeInvite(@Param("inviteId") inviteId: string, @CurrentUser() actor: any) {
    return this.service.revokeInvite(actor.email, inviteId);
  }

  @Get("invites/accept")
  inspectInvite(@Query("token") token: string) {
    return this.service.inspectInvite(token || "");
  }

  @Post("invites/accept")
  acceptInvite(@Body() body: { token?: string; password?: string }) {
    return this.service.acceptInvite(body?.token || "", body?.password || "");
  }

  @Post("change-password")
  changePassword(
    @Body() body: { userId?: string; currentPassword?: string; newPassword?: string; sessionId?: string | null },
    @CurrentUser() actor: any
  ) {
    return this.service.changePassword({
      userId: body?.userId || actor.userId,
      currentPassword: body?.currentPassword || "",
      newPassword: body?.newPassword || "",
      sessionId: body?.sessionId,
    });
  }

  @Get("mfa/status")
  getMfaStatus(@Query("userId") userId: string | undefined, @CurrentUser() actor: any) {
    return this.service.getMfaStatus(userId || actor.userId);
  }

  @Post("mfa/totp/setup")
  setupTotp(@Body() body: { userId?: string; email?: string }, @CurrentUser() actor: any) {
    return this.service.setupTotp(body?.userId || actor.userId, body?.email || actor.email);
  }

  @Post("mfa/totp/verify")
  verifyTotp(
    @Body() body: { userId?: string; sessionId?: string | null; code?: string; mode?: "enroll" | "verify" },
    @CurrentUser() actor: any
  ) {
    return this.service.verifyTotpAndStamp({
      userId: body?.userId || actor.userId,
      sessionId: body?.sessionId,
      code: body?.code || "",
      mode: body?.mode,
    });
  }

  @Post("mfa/webauthn/register/options")
  getWebAuthnRegisterOptions(@Body() body: { userId?: string }, @CurrentUser() actor: any, @Req() req: any) {
    return this.service.getWebAuthnRegisterOptions(body?.userId || actor.userId, req?.headers);
  }

  @Post("mfa/webauthn/register/verify")
  verifyWebAuthnRegister(
    @Body() body: { userId?: string; sessionId?: string | null; credential?: any; label?: string },
    @CurrentUser() actor: any,
    @Req() req: any
  ) {
    return this.service.verifyWebAuthnRegister({
      userId: body?.userId || actor.userId,
      sessionId: body?.sessionId,
      credential: body?.credential,
      label: body?.label,
      headers: req?.headers,
    });
  }

  @Post("mfa/webauthn/authenticate/options")
  getWebAuthnAuthOptions(@Body() body: { userId?: string }, @CurrentUser() actor: any, @Req() req: any) {
    return this.service.getWebAuthnAuthOptions(body?.userId || actor.userId, req?.headers);
  }

  @Post("mfa/verify-factor")
  verifyFactor(
    @Body()
    body: {
      userId?: string;
      sessionId?: string | null;
      method: "totp" | "webauthn" | "recovery";
      code?: string;
      credential?: any;
    },
    @CurrentUser() actor: any,
    @Req() req: any
  ) {
    return this.service.verifyFactorAndStamp({
      userId: body?.userId || actor.userId,
      sessionId: body?.sessionId,
      method: body.method,
      code: body?.code,
      credential: body?.credential,
      headers: req?.headers,
    });
  }

  @Post("mfa/reset/:userId")
  @Roles("SUPER_ADMIN")
  @RequireStepUp(300)
  resetMfa(@Param("userId") targetUserId: string, @CurrentUser() actor: any) {
    return this.service.resetMfaForUser(actor.email, targetUserId);
  }
}

