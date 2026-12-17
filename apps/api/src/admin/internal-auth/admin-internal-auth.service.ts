import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from "@nestjs/common";
import { createHash, createHmac, randomBytes } from "crypto";
import { AdminFunctionalRole, Role } from "@matsrc/db";
import {
  buildAuthenticationOptions,
  buildRegistrationOptions,
  buildTotpOtpAuthUri,
  checkBreachedPassword,
  consumeRecoveryCode,
  decryptMfaSecret,
  encryptMfaSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  generateWebAuthnChallenge,
  getWebAuthnConfig,
  hashPassword,
  type RecoveryCodeRecord,
  validateStrongPassword,
  verifyAuthenticationResponse,
  verifyPassword,
  verifyRegistrationResponse,
  verifyTotpCode,
} from "@matsrc/db/lib/admin-security-crypto";
import { consumeSlidingWindowRateLimit } from "@matsrc/db/lib/redis-rate-limit";
import { AuditService } from "src/admin/audit/audit.service";
import { PrismaService } from "src/prisma/prisma.service";

const ADMIN_SESSION_TOUCH_DEBOUNCE_MS = 60_000;
const ADMIN_INVITE_TTL_MS = 24 * 60 * 60 * 1000;
const WEBAUTHN_CHALLENGE_TTL_MS = 5 * 60 * 1000;

const ALLOWED_MENUS = new Set([
  "dashboard",
  "vendors",
  "kyc",
  "supplier-invoices",
  "buyers",
  "payments",
  "advance-payments",
  "orders",
  "reports",
  "disputes",
  "aggregation",
  "catalog",
  "markup",
  "gst",
  "pricing",
  "notifications",
  "approvals",
  "whatsapp-alerts",
  "audit",
  "access",
]);

const ALLOWED_FUNCTIONAL_ROLES = new Set<string>(Object.values(AdminFunctionalRole));

function getIdleTimeoutMs(): number {
  const parsed = Number(process.env.ADMIN_SESSION_IDLE_TIMEOUT_SECONDS);
  if (Number.isFinite(parsed) && parsed >= 60 && parsed <= 3600) return parsed * 1000;
  return 20 * 60 * 1000;
}

function getAbsTimeoutMs(): number {
  const parsed = Number(process.env.ADMIN_SESSION_MAX_AGE_SECONDS);
  if (Number.isFinite(parsed) && parsed >= 300 && parsed <= 24 * 3600) return parsed * 1000;
  return 8 * 60 * 60 * 1000;
}

function hashContext(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const salt =
    process.env.AUDIT_LOG_SALT?.trim() ||
    process.env.NEXTAUTH_SECRET?.trim() ||
    "matsrc-admin-session-hash";
  return createHmac("sha256", salt).update(raw.trim()).digest("hex");
}

function hashInviteToken(rawToken: string): string {
  return createHash("sha256").update(rawToken.trim(), "utf8").digest("hex");
}

@Injectable()
export class AdminInternalAuthService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService
  ) {}

  private serializeUserSummary(user: any) {
    const menus =
      user.role === "SUPER_ADMIN"
        ? [...ALLOWED_MENUS]
        : (user.adminMenuPermissions ?? []).map((p: any) => p.menu);
    const adminRoles = (user.adminRoleAssignments ?? []).map((r: any) => String(r.role));
    const cred = user.adminCredential;
    const mfaEnrolled =
      Boolean(cred?.mfaEnrolledAt || cred?.totpEnabledAt) || (user.adminPasskeys?.length ?? 0) > 0;

    return {
      id: user.id,
      email: user.email,
      name: user.name || user.email,
      role: user.role,
      menus: menus.length > 0 ? menus : ["dashboard"],
      adminRoles:
        user.role === "SUPER_ADMIN" && !adminRoles.includes("SUPER_ADMIN")
          ? [...adminRoles, "SUPER_ADMIN"]
          : adminRoles,
      mustRotatePassword: Boolean(cred?.mustRotatePassword),
      mfaEnrolled,
    };
  }

  async verifyCredentials(emailInput: string, password: string) {
    const email = emailInput.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email },
      include: {
        adminCredential: true,
        adminMenuPermissions: true,
        adminRoleAssignments: true,
        adminPasskeys: { select: { id: true } },
      },
    });

    if (!user?.adminCredential || (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN")) {
      return { ok: false as const };
    }

    const valid = await verifyPassword(password, user.adminCredential.passwordHash);
    if (!valid) {
      return { ok: false as const };
    }

    return { ok: true as const, user: this.serializeUserSummary(user) };
  }

  async googleLookup(emailInput: string) {
    const email = emailInput.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email },
      include: {
        adminCredential: true,
        adminMenuPermissions: true,
        adminRoleAssignments: true,
        adminPasskeys: { select: { id: true } },
      },
    });
    if (!user || (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN")) {
      return { ok: false as const };
    }
    return { ok: true as const, user: this.serializeUserSummary(user) };
  }

  async refreshUser(params: { userId?: string | null; email?: string | null }) {
    const where = params.userId
      ? { id: params.userId }
      : params.email
        ? { email: params.email.trim().toLowerCase() }
        : null;
    if (!where) return { user: null };

    const user = await this.prisma.user.findUnique({
      where,
      include: {
        adminCredential: {
          select: { mustRotatePassword: true, mfaEnrolledAt: true, totpEnabledAt: true },
        },
        adminMenuPermissions: { select: { menu: true } },
        adminRoleAssignments: { select: { role: true } },
        adminPasskeys: { select: { id: true }, take: 1 },
      },
    });

    if (!user || (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN")) {
      return { user: null };
    }
    return { user: this.serializeUserSummary(user) };
  }

  async createSession(params: {
    userId: string;
    ip?: string | null;
    userAgent?: string | null;
    mfaVerifiedAt?: number | null;
    lastStepUpAt?: number | null;
    rotatedFromId?: string | null;
    now?: number;
  }) {
    const now = params.now ?? Date.now();
    const idleMs = getIdleTimeoutMs();
    const absMs = getAbsTimeoutMs();
    const absExpiresAt = now + absMs;
    const idleExpiresAt = Math.min(absExpiresAt, now + idleMs);
    const ipHash = hashContext(params.ip);
    const userAgentHash = hashContext(params.userAgent);

    let unseenDevice = false;
    if (ipHash || userAgentHash) {
      const priorCount = await this.prisma.adminSession.count({ where: { userId: params.userId } });
      if (priorCount > 0) {
        const match = await this.prisma.adminSession.findFirst({
          where: {
            userId: params.userId,
            ...(ipHash ? { ipHash } : {}),
            ...(userAgentHash ? { userAgentHash } : {}),
          },
          select: { id: true },
        });
        unseenDevice = !match;
      }
    }

    const created = await this.prisma.adminSession.create({
      data: {
        userId: params.userId,
        ipHash,
        userAgentHash,
        mfaVerifiedAt: typeof params.mfaVerifiedAt === "number" ? new Date(params.mfaVerifiedAt) : null,
        lastStepUpAt: typeof params.lastStepUpAt === "number" ? new Date(params.lastStepUpAt) : null,
        lastActivityAt: new Date(now),
        idleExpiresAt: new Date(idleExpiresAt),
        expiresAt: new Date(absExpiresAt),
        rotatedFromId: params.rotatedFromId ?? null,
      },
    });

    return { sessionId: created.id, idleExpiresAt, absExpiresAt, unseenDevice };
  }

  async validateAndTouchSession(sessionId: string | null | undefined, now = Date.now()) {
    if (!sessionId) {
      if (process.env.ADMIN_REVOCABLE_SESSIONS === "true") {
        return { valid: false as const, reason: "Missing server session ID" };
      }
      return {
        valid: true as const,
        idleExpiresAt: now + getIdleTimeoutMs(),
        absExpiresAt: now + getAbsTimeoutMs(),
        mfaVerifiedAt: null,
        lastStepUpAt: null,
      };
    }

    const record = await this.prisma.adminSession.findUnique({
      where: { id: sessionId },
      select: {
        id: true,
        mfaVerifiedAt: true,
        lastStepUpAt: true,
        lastActivityAt: true,
        idleExpiresAt: true,
        expiresAt: true,
        revokedAt: true,
      },
    });

    if (!record) return { valid: false as const, reason: "Session not found" };
    if (record.revokedAt) return { valid: false as const, reason: "Session revoked" };
    if (now >= record.expiresAt.getTime()) return { valid: false as const, reason: "Absolute timeout expired" };
    if (now >= record.idleExpiresAt.getTime()) return { valid: false as const, reason: "Idle timeout expired" };

    const absExpiresAt = record.expiresAt.getTime();
    const nextIdleExpiresAt = Math.min(absExpiresAt, now + getIdleTimeoutMs());

    if (now - record.lastActivityAt.getTime() >= ADMIN_SESSION_TOUCH_DEBOUNCE_MS) {
      await this.prisma.adminSession
        .update({
          where: { id: record.id },
          data: { lastActivityAt: new Date(now), idleExpiresAt: new Date(nextIdleExpiresAt) },
        })
        .catch(() => {});
    }

    return {
      valid: true as const,
      idleExpiresAt: nextIdleExpiresAt,
      absExpiresAt,
      mfaVerifiedAt: record.mfaVerifiedAt ? record.mfaVerifiedAt.getTime() : null,
      lastStepUpAt: record.lastStepUpAt ? record.lastStepUpAt.getTime() : null,
    };
  }

  async rotateSession(params: { oldSessionId?: string | null; userId: string; reason: string; now?: number }) {
    const now = params.now ?? Date.now();
    let mfaVerifiedAt: number | null = null;
    let lastStepUpAt: number | null = null;
    if (params.oldSessionId) {
      const prev = await this.prisma.adminSession.findUnique({
        where: { id: params.oldSessionId },
        select: { mfaVerifiedAt: true, lastStepUpAt: true },
      });
      mfaVerifiedAt = prev?.mfaVerifiedAt ? prev.mfaVerifiedAt.getTime() : null;
      lastStepUpAt = prev?.lastStepUpAt ? prev.lastStepUpAt.getTime() : null;
      await this.revokeSession(params.oldSessionId, params.reason, now);
    }
    return this.createSession({
      userId: params.userId,
      rotatedFromId: params.oldSessionId ?? null,
      mfaVerifiedAt,
      lastStepUpAt,
      now,
    });
  }

  async revokeSession(sessionId: string | null | undefined, reason: string, now = Date.now()) {
    if (!sessionId) return { ok: true };
    await this.prisma.adminSession.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date(now), revokeReason: reason },
    });
    return { ok: true };
  }

  async revokeAllSessions(userId: string, reason: string, now = Date.now()) {
    await this.prisma.adminSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date(now), revokeReason: reason },
    });
    return { ok: true };
  }

  async getAccessOverview() {
    const users = await this.prisma.user.findMany({
      where: { role: { in: [Role.SUPER_ADMIN, Role.ADMIN] } },
      include: {
        adminMenuPermissions: true,
        adminRoleAssignments: true,
        adminCredential: { select: { mfaEnrolledAt: true, totpEnabledAt: true } },
        adminPasskeys: { select: { id: true }, take: 1 },
      },
      orderBy: { createdAt: "asc" },
    });

    const pendingInvites = await this.prisma.adminInvite.findMany({
      where: { acceptedAt: null, revokedAt: null },
      orderBy: { createdAt: "desc" },
      select: { id: true, name: true, email: true, expiresAt: true },
    });

    return {
      users: users.map((u) => this.serializeUserSummary(u)),
      pendingInvites: pendingInvites.map((inv) => ({
        id: inv.id,
        name: inv.name,
        email: inv.email,
        expiresAt: inv.expiresAt.toISOString(),
      })),
    };
  }

  async updateAccess(params: {
    actorEmail: string;
    targetUserId: string;
    menus: string[];
    adminRoles?: string[];
  }) {
    const actor = await this.prisma.user.findUnique({ where: { email: params.actorEmail.trim().toLowerCase() } });
    if (!actor || actor.role !== "SUPER_ADMIN") {
      throw new ForbiddenException("Only super admin can assign permissions");
    }

    const target = await this.prisma.user.findUnique({
      where: { id: params.targetUserId },
      include: { adminMenuPermissions: true, adminRoleAssignments: true },
    });
    if (!target) throw new NotFoundException("Admin user not found");
    if (target.role !== "ADMIN" && target.role !== "SUPER_ADMIN") {
      throw new BadRequestException("Permissions can only be assigned to admin users");
    }
    if (target.role === "SUPER_ADMIN" && params.adminRoles === undefined) {
      throw new BadRequestException("Super admin already has full menu access");
    }

    const filteredMenus = (Array.isArray(params.menus) ? params.menus : []).filter((m) => ALLOWED_MENUS.has(m));
    const normalizedMenus = filteredMenus.length > 0 ? Array.from(new Set(filteredMenus)) : ["dashboard"];

    const filteredRoles = Array.isArray(params.adminRoles)
      ? Array.from(new Set(params.adminRoles.map((r) => String(r).toUpperCase()).filter((r) => ALLOWED_FUNCTIONAL_ROLES.has(r))))
      : undefined;

    await this.prisma.$transaction(async (tx) => {
      if (target.role === "ADMIN") {
        await tx.adminMenuPermission.deleteMany({ where: { userId: target.id } });
        await tx.adminMenuPermission.createMany({
          data: normalizedMenus.map((menu) => ({ userId: target.id, menu })),
        });
      }
      if (filteredRoles !== undefined) {
        await tx.adminRoleAssignment.deleteMany({ where: { userId: target.id } });
        if (filteredRoles.length > 0) {
          await tx.adminRoleAssignment.createMany({
            data: filteredRoles.map((role) => ({
              userId: target.id,
              role: role as AdminFunctionalRole,
              grantedById: actor.id,
            })),
          });
        }
      }
    });

    await this.revokeAllSessions(target.id, "PERMISSIONS_UPDATED");

    await this.auditService?.recordAudit({
      actorId: actor.id,
      action: "ADMIN_ACCESS_UPDATED",
      entityType: "User",
      entityId: target.id,
      beforeState: {
        menus: target.adminMenuPermissions.map((p) => p.menu),
        adminRoles: target.adminRoleAssignments.map((r) => r.role),
      },
      afterState: {
        menus: target.role === "ADMIN" ? normalizedMenus : "SUPER_ADMIN_ALL",
        adminRoles: filteredRoles ?? target.adminRoleAssignments.map((r) => r.role),
      },
    });

    return { ok: true, menus: normalizedMenus, adminRoles: filteredRoles };
  }

  async createInvite(params: {
    actorEmail: string;
    name: string;
    email: string;
    menus?: string[];
    adminRoles?: string[];
    baseUrl?: string;
  }) {
    const actor = await this.prisma.user.findUnique({ where: { email: params.actorEmail.trim().toLowerCase() } });
    if (!actor || actor.role !== "SUPER_ADMIN") {
      throw new ForbiddenException("Only super admin can invite admin users");
    }

    const name = params.name.trim();
    const email = params.email.trim().toLowerCase();
    if (!name || !email || !email.includes("@")) {
      throw new BadRequestException("Valid name and corporate email are required");
    }

    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) {
      throw new ConflictException("An account already exists for this email");
    }

    const menus = (params.menus ?? []).filter((m) => ALLOWED_MENUS.has(m));
    const effectiveMenus = menus.length > 0 ? Array.from(new Set(menus)) : ["dashboard"];

    const now = new Date();
    const expiresAt = new Date(now.getTime() + ADMIN_INVITE_TTL_MS);
    const rawToken = randomBytes(32).toString("base64url");

    await this.prisma.adminInvite.updateMany({
      where: { email, acceptedAt: null, revokedAt: null },
      data: { revokedAt: now },
    });

    const invite = await this.prisma.adminInvite.create({
      data: {
        email,
        name,
        role: "ADMIN",
        menus: effectiveMenus,
        tokenHash: hashInviteToken(rawToken),
        invitedById: actor.id,
        expiresAt,
      },
    });

    await this.auditService?.recordAudit({
      actorId: actor.id,
      action: "ADMIN_INVITE_CREATED",
      entityType: "AdminInvite",
      entityId: invite.id,
      metadata: { targetEmailDomain: email.split("@")[1] || "", menus: effectiveMenus },
    });

    const origin = (params.baseUrl || "https://admin.buildohub.in").replace(/\/+$/, "");
    return {
      ok: true,
      invite: {
        id: invite.id,
        email: invite.email,
        name: invite.name,
        menus: effectiveMenus,
        expiresAt: expiresAt.toISOString(),
      },
      inviteUrl: `${origin}/invite/accept?token=${encodeURIComponent(rawToken)}`,
    };
  }

  async revokeInvite(actorEmail: string, inviteId: string) {
    const actor = await this.prisma.user.findUnique({ where: { email: actorEmail.trim().toLowerCase() } });
    if (!actor || actor.role !== "SUPER_ADMIN") {
      throw new ForbiddenException("Only super admin can revoke invites");
    }
    const res = await this.prisma.adminInvite.updateMany({
      where: { id: inviteId, acceptedAt: null, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (res.count === 0) throw new NotFoundException("Invite not found or already closed");
    return { ok: true };
  }

  async inspectInvite(rawToken: string) {
    const token = rawToken.trim();
    if (!token || token.length < 16) {
      throw new BadRequestException("Invalid invite token");
    }
    const invite = await this.prisma.adminInvite.findUnique({ where: { tokenHash: hashInviteToken(token) } });
    if (!invite || invite.revokedAt) throw new NotFoundException("Invite link is invalid or revoked");
    if (invite.acceptedAt || invite.expiresAt.getTime() <= Date.now()) {
      throw new GoneException("Invite link has expired or already been used");
    }
    return {
      ok: true,
      invite: { email: invite.email, name: invite.name, expiresAt: invite.expiresAt.toISOString() },
    };
  }

  async acceptInvite(token: string, password: string) {
    const info = await this.inspectInvite(token);
    const policy = validateStrongPassword(password, { email: info.invite.email, name: info.invite.name });
    if (!policy.valid) throw new BadRequestException(policy.reason || "Invalid password");

    const breached = await checkBreachedPassword(password);
    if (!breached.safe) throw new BadRequestException(breached.reason || "Password appears in breaches");

    const existing = await this.prisma.user.findUnique({ where: { email: info.invite.email } });
    if (existing) throw new ConflictException("Account already exists for this email");

    const inviteRow = await this.prisma.adminInvite.findUnique({
      where: { tokenHash: hashInviteToken(token) },
    });
    if (!inviteRow) throw new NotFoundException("Invite not found");

    const menus = (Array.isArray(inviteRow.menus) ? (inviteRow.menus as string[]) : []).filter((m) =>
      ALLOWED_MENUS.has(m)
    );
    const effectiveMenus = menus.length > 0 ? menus : ["dashboard"];
    const passwordHash = await hashPassword(password);
    const now = new Date();

    const user = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.adminInvite.updateMany({
        where: { id: inviteRow.id, acceptedAt: null, revokedAt: null, expiresAt: { gt: now } },
        data: { acceptedAt: now },
      });
      if (claimed.count !== 1) throw new GoneException("Invite link is no longer valid");

      return tx.user.create({
        data: {
          email: inviteRow.email,
          name: inviteRow.name,
          role: "ADMIN",
          adminCredential: {
            create: { passwordHash, passwordRotatedAt: now, mustRotatePassword: false },
          },
          adminMenuPermissions: {
            create: effectiveMenus.map((menu) => ({ menu })),
          },
        },
        select: { id: true, email: true, name: true, role: true },
      });
    });

    await this.auditService?.recordAudit({
      actorId: user.id,
      action: "ADMIN_INVITE_ACCEPTED",
      entityType: "User",
      entityId: user.id,
    });

    return { ok: true, user: { ...user, menus: effectiveMenus } };
  }

  async changePassword(params: {
    userId: string;
    currentPassword: string;
    newPassword: string;
    sessionId?: string | null;
  }) {
    const user = await this.prisma.user.findUnique({
      where: { id: params.userId },
      include: { adminCredential: true },
    });
    if (!user?.adminCredential) throw new BadRequestException("Admin credential not found");

    const validCurrent = await verifyPassword(params.currentPassword, user.adminCredential.passwordHash);
    if (!validCurrent) throw new UnauthorizedException("Current password is incorrect");

    const policy = validateStrongPassword(params.newPassword, { email: user.email, name: user.name });
    if (!policy.valid) throw new BadRequestException(policy.reason || "Invalid new password");

    const breached = await checkBreachedPassword(params.newPassword);
    if (!breached.safe) throw new BadRequestException(breached.reason || "Password appears in breaches");

    const newHash = await hashPassword(params.newPassword);
    const now = new Date();

    await this.prisma.adminCredential.update({
      where: { userId: user.id },
      data: { passwordHash: newHash, passwordRotatedAt: now, mustRotatePassword: false },
    });

    if (params.sessionId) {
      await this.prisma.adminSession.updateMany({
        where: { userId: user.id, id: { not: params.sessionId }, revokedAt: null },
        data: { revokedAt: now, revokeReason: "PASSWORD_ROTATED" },
      });
    }

    await this.auditService?.recordAudit({
      actorId: user.id,
      action: "ADMIN_PASSWORD_ROTATED",
      entityType: "User",
      entityId: user.id,
    });

    return { ok: true };
  }

  async getMfaStatus(userId: string) {
    const cred = await this.prisma.adminCredential.findUnique({
      where: { userId },
      select: {
        totpEnabledAt: true,
        mfaEnrolledAt: true,
        mustRotatePassword: true,
        recoveryCodesHash: true,
      },
    });
    const passkeys = await this.prisma.adminPasskey.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      select: { id: true, label: true, createdAt: true, lastUsedAt: true },
    });

    const recoveryRemaining = Array.isArray(cred?.recoveryCodesHash)
      ? (cred!.recoveryCodesHash as Array<{ usedAt?: string | null }>).filter((r) => !r?.usedAt).length
      : 0;
    const totpEnabled = Boolean(cred?.totpEnabledAt);
    const mfaEnrolled = totpEnabled || passkeys.length > 0 || Boolean(cred?.mfaEnrolledAt);

    return {
      mfaEnrolled,
      totpEnabled,
      passkeys,
      recoveryRemaining,
      mustRotatePassword: Boolean(cred?.mustRotatePassword),
    };
  }

  async setupTotp(userId: string, email: string) {
    const secret = generateTotpSecret();
    const encryptedPending = encryptMfaSecret(secret);
    await this.prisma.adminCredential.update({
      where: { userId },
      data: { totpPendingSecretEncrypted: encryptedPending },
    });
    return {
      ok: true,
      manualSecret: secret,
      otpauthUri: buildTotpOtpAuthUri({ secret, email }),
    };
  }

  private async stampSession(sessionId: string | null | undefined, now = Date.now()) {
    const timestamp = new Date(now);
    if (sessionId) {
      await this.prisma.adminSession
        .updateMany({
          where: { id: sessionId, revokedAt: null },
          data: { mfaVerifiedAt: timestamp, lastStepUpAt: timestamp, lastActivityAt: timestamp },
        })
        .catch(() => {});
    }
    return { mfaVerifiedAt: now, stepUpVerifiedAt: now };
  }

  async verifyTotpAndStamp(params: {
    userId: string;
    sessionId?: string | null;
    code: string;
    mode?: "enroll" | "verify";
  }) {
    const rl = await consumeSlidingWindowRateLimit({
      key: `admin:mfa:verify:${params.userId}`,
      limit: 10,
      windowMs: 5 * 60_000,
      failClosedOnOutage: true,
    });
    if (rl.unavailable || !rl.allowed) {
      throw new BadRequestException("Too many MFA attempts. Wait 5 minutes and try again.");
    }

    const cred = await this.prisma.adminCredential.findUnique({ where: { userId: params.userId } });
    if (!cred) throw new BadRequestException("Admin credential not found");

    const isEnrollMode = params.mode === "enroll";
    const encryptedSecret = isEnrollMode
      ? cred.totpPendingSecretEncrypted
      : cred.totpSecretEncrypted || cred.totpPendingSecretEncrypted;
    if (!encryptedSecret) throw new BadRequestException("TOTP setup has not been started");

    const secret = decryptMfaSecret(encryptedSecret);
    const verified = verifyTotpCode({
      secret,
      code: params.code,
      lastStepUsed: isEnrollMode ? null : cred.totpLastStepUsed,
    });
    if (!verified.ok) throw new UnauthorizedException(verified.reason);

    const nowDate = new Date();
    let plainRecoveryCodes: string[] | undefined;

    if (isEnrollMode || !cred.totpEnabledAt) {
      const existingRecovery = Array.isArray(cred.recoveryCodesHash)
        ? (cred.recoveryCodesHash as RecoveryCodeRecord[])
        : [];
      let recoveryPayload = existingRecovery;
      if (existingRecovery.length === 0) {
        const minted = generateRecoveryCodes(10);
        plainRecoveryCodes = minted.plainCodes;
        recoveryPayload = minted.hashedRecords;
      }
      await this.prisma.adminCredential.update({
        where: { userId: params.userId },
        data: {
          totpSecretEncrypted: encryptedSecret,
          totpPendingSecretEncrypted: null,
          totpEnabledAt: cred.totpEnabledAt ?? nowDate,
          totpLastStepUsed: verified.step,
          mfaEnrolledAt: cred.mfaEnrolledAt ?? nowDate,
          recoveryCodesHash: recoveryPayload as any,
        },
      });
    } else {
      await this.prisma.adminCredential.update({
        where: { userId: params.userId },
        data: { totpLastStepUsed: verified.step },
      });
    }

    const stamped = await this.stampSession(params.sessionId);
    return { ok: true, ...stamped, ...(plainRecoveryCodes ? { recoveryCodes: plainRecoveryCodes } : {}) };
  }

  async getWebAuthnRegisterOptions(userId: string, headers: any) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, name: true, adminPasskeys: { select: { credentialId: true } } },
    });
    if (!user?.email) throw new NotFoundException("Admin user not found");

    const challenge = generateWebAuthnChallenge();
    await this.prisma.adminCredential.update({
      where: { userId: user.id },
      data: {
        webauthnChallenge: challenge,
        webauthnChallengeExpiresAt: new Date(Date.now() + WEBAUTHN_CHALLENGE_TTL_MS),
      },
    });

    const config = getWebAuthnConfig({ get: (k) => headers?.[k.toLowerCase()] ?? null });
    return {
      options: buildRegistrationOptions({
        userId: user.id,
        userEmail: user.email,
        userName: user.name,
        challenge,
        config,
        excludeCredentialIds: user.adminPasskeys.map((pk) => pk.credentialId),
      }),
    };
  }

  async verifyWebAuthnRegister(params: {
    userId: string;
    sessionId?: string | null;
    credential: any;
    label?: string;
    headers: any;
  }) {
    const cred = await this.prisma.adminCredential.findUnique({ where: { userId: params.userId } });
    if (
      !cred?.webauthnChallenge ||
      !cred.webauthnChallengeExpiresAt ||
      cred.webauthnChallengeExpiresAt.getTime() <= Date.now()
    ) {
      throw new BadRequestException("Registration challenge expired");
    }

    const config = getWebAuthnConfig({ get: (k) => params.headers?.[k.toLowerCase()] ?? null });
    let verified;
    try {
      verified = verifyRegistrationResponse({
        credential: params.credential,
        expectedChallenge: cred.webauthnChallenge,
        config,
      });
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : "Passkey verification failed");
    }

    const existingRecovery = Array.isArray(cred.recoveryCodesHash)
      ? (cred.recoveryCodesHash as RecoveryCodeRecord[])
      : [];
    let plainRecoveryCodes: string[] | undefined;
    let recoveryPayload = existingRecovery;
    if (existingRecovery.length === 0) {
      const minted = generateRecoveryCodes(10);
      plainRecoveryCodes = minted.plainCodes;
      recoveryPayload = minted.hashedRecords;
    }

    const nowDate = new Date();
    const label = (params.label || "Security Key / Passkey").trim().slice(0, 64);

    await this.prisma.$transaction([
      this.prisma.adminPasskey.create({
        data: {
          userId: params.userId,
          credentialId: verified.credentialId,
          publicKey: verified.publicKey,
          algorithm: verified.algorithm,
          counter: verified.counter,
          transports: verified.transports,
          label,
        },
      }),
      this.prisma.adminCredential.update({
        where: { userId: params.userId },
        data: {
          webauthnChallenge: null,
          webauthnChallengeExpiresAt: null,
          mfaEnrolledAt: cred.mfaEnrolledAt ?? nowDate,
          recoveryCodesHash: recoveryPayload as any,
        },
      }),
    ]);

    const stamped = await this.stampSession(params.sessionId);
    return { ok: true, ...stamped, ...(plainRecoveryCodes ? { recoveryCodes: plainRecoveryCodes } : {}) };
  }

  async getWebAuthnAuthOptions(userId: string, headers: any) {
    const passkeys = await this.prisma.adminPasskey.findMany({
      where: { userId },
      select: { credentialId: true, transports: true },
    });
    if (passkeys.length === 0) throw new BadRequestException("No passkeys registered");

    const challenge = generateWebAuthnChallenge();
    await this.prisma.adminCredential.update({
      where: { userId },
      data: {
        webauthnChallenge: challenge,
        webauthnChallengeExpiresAt: new Date(Date.now() + WEBAUTHN_CHALLENGE_TTL_MS),
      },
    });
    const config = getWebAuthnConfig({ get: (k) => headers?.[k.toLowerCase()] ?? null });
    return { options: buildAuthenticationOptions({ challenge, config, allowCredentials: passkeys }) };
  }

  async verifyFactorAndStamp(params: {
    userId: string;
    sessionId?: string | null;
    method: "totp" | "webauthn" | "recovery";
    code?: string;
    credential?: any;
    headers?: any;
  }) {
    if (params.method === "totp") {
      return this.verifyTotpAndStamp({
        userId: params.userId,
        sessionId: params.sessionId,
        code: params.code || "",
        mode: "verify",
      });
    }

    const rl = await consumeSlidingWindowRateLimit({
      key: `admin:mfa:verify:${params.userId}`,
      limit: 10,
      windowMs: 5 * 60_000,
      failClosedOnOutage: true,
    });
    if (rl.unavailable || !rl.allowed) {
      throw new BadRequestException("Too many MFA attempts. Wait 5 minutes.");
    }

    const cred = await this.prisma.adminCredential.findUnique({ where: { userId: params.userId } });
    if (!cred) throw new BadRequestException("Admin credential not found");

    if (params.method === "recovery") {
      const records = Array.isArray(cred.recoveryCodesHash)
        ? (cred.recoveryCodesHash as RecoveryCodeRecord[])
        : [];
      const consumed = consumeRecoveryCode(records, params.code || "");
      if (!consumed.ok) throw new UnauthorizedException("Invalid or already-used recovery code");
      await this.prisma.adminCredential.update({
        where: { userId: params.userId },
        data: { recoveryCodesHash: consumed.updatedRecords as any },
      });
      const stamped = await this.stampSession(params.sessionId);
      return { ok: true, ...stamped };
    }

    if (
      !cred.webauthnChallenge ||
      !cred.webauthnChallengeExpiresAt ||
      cred.webauthnChallengeExpiresAt.getTime() <= Date.now()
    ) {
      throw new BadRequestException("Passkey challenge expired");
    }

    const credentialId = String(params.credential?.id || "").trim();
    const passkey = await this.prisma.adminPasskey.findUnique({ where: { credentialId } });
    if (!passkey || passkey.userId !== params.userId) {
      throw new UnauthorizedException("Passkey not recognized");
    }

    const config = getWebAuthnConfig({ get: (k) => params.headers?.[k.toLowerCase()] ?? null });
    let result;
    try {
      result = verifyAuthenticationResponse({
        credential: params.credential,
        passkey,
        expectedChallenge: cred.webauthnChallenge,
        config,
      });
    } catch (error) {
      throw new UnauthorizedException(error instanceof Error ? error.message : "Passkey verification failed");
    }

    await this.prisma.$transaction([
      this.prisma.adminPasskey.update({
        where: { id: passkey.id },
        data: { counter: result.newCounter, lastUsedAt: new Date() },
      }),
      this.prisma.adminCredential.update({
        where: { userId: params.userId },
        data: { webauthnChallenge: null, webauthnChallengeExpiresAt: null },
      }),
    ]);

    const stamped = await this.stampSession(params.sessionId);
    return { ok: true, ...stamped };
  }

  async resetMfaForUser(actorEmail: string, targetUserId: string) {
    const actor = await this.prisma.user.findUnique({ where: { email: actorEmail.trim().toLowerCase() } });
    if (!actor || actor.role !== "SUPER_ADMIN") {
      throw new ForbiddenException("Only SUPER_ADMIN can reset admin MFA");
    }

    const target = await this.prisma.user.findUnique({ where: { id: targetUserId } });
    if (!target || (target.role !== "ADMIN" && target.role !== "SUPER_ADMIN")) {
      throw new NotFoundException("Admin user not found");
    }

    await this.prisma.$transaction([
      this.prisma.adminPasskey.deleteMany({ where: { userId: target.id } }),
      this.prisma.adminCredential.updateMany({
        where: { userId: target.id },
        data: {
          totpSecretEncrypted: null,
          totpPendingSecretEncrypted: null,
          totpEnabledAt: null,
          totpLastStepUsed: null,
          recoveryCodesHash: undefined,
          mfaEnrolledAt: null,
          webauthnChallenge: null,
          webauthnChallengeExpiresAt: null,
        },
      }),
    ]);

    await this.revokeAllSessions(target.id, "MFA_RESET_BY_SUPER_ADMIN");
    await this.auditService?.recordAudit({
      actorId: actor.id,
      action: "ADMIN_MFA_RESET",
      entityType: "User",
      entityId: target.id,
    });

    return { ok: true };
  }
}

