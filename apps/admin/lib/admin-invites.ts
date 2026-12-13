import { createHash, randomBytes } from "crypto";
import { ADMIN_INVITE_TTL_HOURS } from "./mfa-constants";
import { checkBreachedPassword, validateStrongPassword } from "./password-policy";
import { allMenus, DEFAULT_ADMIN_MENUS, type AdminMenu } from "./rbac-shared";

export type AdminInviteDeps = {
  prisma: {
    user: {
      findUnique: (args: any) => Promise<any>;
      create: (args: any) => Promise<any>;
    };
    adminInvite: {
      findUnique: (args: any) => Promise<any>;
      findMany: (args: any) => Promise<any[]>;
      create: (args: any) => Promise<any>;
      update: (args: any) => Promise<any>;
      updateMany: (args: any) => Promise<any>;
    };
    $transaction?: <T>(fn: (tx: any) => Promise<T>) => Promise<T>;
  };
  hashPassword: (password: string) => Promise<string>;
  checkBreachedPassword?: typeof checkBreachedPassword;
};

export function hashInviteToken(rawToken: string): string {
  return createHash("sha256").update(rawToken.trim(), "utf8").digest("hex");
}

export async function createAdminInvite(
  deps: AdminInviteDeps,
  input: {
    sessionEmail?: string | null;
    name?: string;
    email?: string;
    menus?: string[];
    baseUrl?: string;
    now?: Date;
  }
): Promise<{
  status: number;
  body:
    | {
        ok: true;
        invite: {
          id: string;
          email: string;
          name: string;
          menus: AdminMenu[];
          expiresAt: string;
        };
        inviteUrl: string;
      }
    | { message: string; code?: string };
}> {
  const actorEmail = (input.sessionEmail || "").trim().toLowerCase();
  if (!actorEmail) {
    return { status: 401, body: { message: "Unauthorized" } };
  }

  const actor = await deps.prisma.user.findUnique({ where: { email: actorEmail } });
  if (!actor || actor.role !== "SUPER_ADMIN") {
    return { status: 403, body: { message: "Only super admin can invite admin users" } };
  }

  const name = (input.name || "").trim();
  const email = (input.email || "").trim().toLowerCase();
  if (!name || !email || !email.includes("@")) {
    return { status: 400, body: { message: "Valid name and corporate email are required" } };
  }

  const existing = await deps.prisma.user.findUnique({ where: { email } });
  if (existing) {
    return { status: 409, body: { message: "An account already exists for this email" } };
  }

  const allowed = new Set<AdminMenu>(allMenus());
  const requested = Array.isArray(input.menus)
    ? input.menus.filter((m): m is AdminMenu => allowed.has(m as AdminMenu))
    : [];
  const menus: AdminMenu[] = requested.length > 0 ? requested : [...DEFAULT_ADMIN_MENUS];

  const now = input.now ?? new Date();
  const expiresAt = new Date(now.getTime() + ADMIN_INVITE_TTL_HOURS * 60 * 60 * 1000);
  const rawToken = randomBytes(32).toString("base64url");
  const tokenHash = hashInviteToken(rawToken);

  await deps.prisma.adminInvite.updateMany({
    where: { email, acceptedAt: null, revokedAt: null },
    data: { revokedAt: now },
  });

  const invite = await deps.prisma.adminInvite.create({
    data: {
      email,
      name,
      role: "ADMIN",
      menus,
      tokenHash,
      invitedById: actor.id,
      expiresAt,
    },
  });

  const origin = (input.baseUrl || "https://admin.buildohub.in").replace(/\/+$/, "");
  const inviteUrl = `${origin}/invite/accept?token=${encodeURIComponent(rawToken)}`;

  return {
    status: 201,
    body: {
      ok: true,
      invite: {
        id: invite.id,
        email: invite.email,
        name: invite.name,
        menus,
        expiresAt: new Date(invite.expiresAt).toISOString(),
      },
      inviteUrl,
    },
  };
}

export async function inspectAdminInvite(
  deps: Pick<AdminInviteDeps, "prisma">,
  rawToken: string,
  now = new Date()
): Promise<
  | { ok: true; invite: { email: string; name: string; expiresAt: string } }
  | { ok: false; status: number; message: string }
> {
  const token = rawToken.trim();
  if (!token || token.length < 16) {
    return { ok: false, status: 400, message: "Invalid invite token" };
  }

  const invite = await deps.prisma.adminInvite.findUnique({
    where: { tokenHash: hashInviteToken(token) },
  });

  if (!invite || invite.revokedAt) {
    return { ok: false, status: 404, message: "Invite link is invalid or revoked" };
  }
  if (invite.acceptedAt) {
    return { ok: false, status: 410, message: "Invite link has already been used" };
  }
  if (new Date(invite.expiresAt).getTime() <= now.getTime()) {
    return { ok: false, status: 410, message: "Invite link has expired" };
  }

  return {
    ok: true,
    invite: {
      email: invite.email,
      name: invite.name,
      expiresAt: new Date(invite.expiresAt).toISOString(),
    },
  };
}

export async function acceptAdminInvite(
  deps: AdminInviteDeps,
  input: {
    token?: string;
    password?: string;
    now?: Date;
  }
): Promise<{
  status: number;
  body:
    | {
        ok: true;
        user: {
          id: string;
          email: string;
          name: string;
          role: "ADMIN";
          menus: AdminMenu[];
        };
      }
    | { message: string };
}> {
  const now = input.now ?? new Date();
  const inspected = await inspectAdminInvite(deps, input.token ?? "", now);
  if (!inspected.ok) {
    return { status: inspected.status, body: { message: inspected.message } };
  }

  const password = input.password ?? "";
  const policy = validateStrongPassword(password, {
    email: inspected.invite.email,
    name: inspected.invite.name,
  });
  if (!policy.valid) {
    return { status: 400, body: { message: policy.reason || "Invalid password" } };
  }

  const breachCheck = await (deps.checkBreachedPassword ?? checkBreachedPassword)(password);
  if (!breachCheck.safe) {
    return {
      status: 400,
      body: { message: breachCheck.reason || "Password appears in known breaches" },
    };
  }

  const existing = await deps.prisma.user.findUnique({
    where: { email: inspected.invite.email },
  });
  if (existing) {
    return { status: 409, body: { message: "Account already exists for this email" } };
  }

  const inviteRow = await deps.prisma.adminInvite.findUnique({
    where: { tokenHash: hashInviteToken(input.token!) },
  });
  const allowed = new Set<AdminMenu>(allMenus());
  const rawMenus = Array.isArray(inviteRow?.menus) ? (inviteRow.menus as string[]) : [];
  const menus: AdminMenu[] = rawMenus.filter((m): m is AdminMenu => allowed.has(m as AdminMenu));
  const effectiveMenus = menus.length > 0 ? menus : [...DEFAULT_ADMIN_MENUS];

  const passwordHash = await deps.hashPassword(password);

  const runTx = async (tx: any) => {
    const claimed = await tx.adminInvite.updateMany({
      where: {
        id: inviteRow.id,
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: now },
      },
      data: { acceptedAt: now },
    });
    if (claimed.count !== 1) {
      return null;
    }

    const user = await tx.user.create({
      data: {
        email: inviteRow.email,
        name: inviteRow.name,
        role: "ADMIN",
        adminCredential: {
          create: {
            passwordHash,
            passwordRotatedAt: now,
            mustRotatePassword: false,
          },
        },
        adminMenuPermissions: {
          create: effectiveMenus.map((menu) => ({ menu })),
        },
      },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
      },
    });
    return user;
  };

  const created = deps.prisma.$transaction
    ? await deps.prisma.$transaction(runTx)
    : await runTx(deps.prisma);

  if (!created) {
    return { status: 410, body: { message: "Invite link is no longer valid" } };
  }

  return {
    status: 201,
    body: {
      ok: true,
      user: {
        id: created.id,
        email: created.email,
        name: created.name,
        role: "ADMIN",
        menus: effectiveMenus,
      },
    },
  };
}

