import { allMenus, DEFAULT_ADMIN_MENUS, type AdminMenu } from "./rbac-shared";

export type RegisterAdminDeps = {
  prisma: {
    user: {
      findUnique: (args: { where: { email: string } }) => Promise<any>;
      create: (args: any) => Promise<any>;
    };
  };
  hashPassword: (password: string) => Promise<string>;
};

export type RegisterAdminInput = {
  sessionEmail?: string | null;
  name?: string;
  email?: string;
  password?: string;
  menus?: string[];
};

export type RegisterAdminResult = {
  status: number;
  body:
    | {
        ok: true;
        role: "ADMIN";
        user: {
          id: string;
          name: string | null;
          email: string | null;
          role: "ADMIN";
          menus: AdminMenu[];
        };
      }
    | { message: string };
};

export async function registerAdminUser(
  deps: RegisterAdminDeps,
  input: RegisterAdminInput
): Promise<RegisterAdminResult> {
  const sessionEmail = (input.sessionEmail || "").trim().toLowerCase();
  if (!sessionEmail) {
    return { status: 401, body: { message: "Unauthorized" } };
  }

  const actor = await deps.prisma.user.findUnique({ where: { email: sessionEmail } });
  if (!actor || actor.role !== "SUPER_ADMIN") {
    return {
      status: 403,
      body: { message: "Only super admin can register new admin users" },
    };
  }

  const name = (input.name || "").trim();
  const email = (input.email || "").trim().toLowerCase();
  const password = input.password || "";

  if (!name || !email || !email.includes("@") || password.length < 8) {
    return {
      status: 400,
      body: { message: "Name, valid email, and password (min 8 chars) are required" },
    };
  }

  const exists = await deps.prisma.user.findUnique({ where: { email } });
  if (exists) {
    return { status: 409, body: { message: "Account already exists" } };
  }

  const allowed = new Set<AdminMenu>(allMenus());
  const requestedMenus = Array.isArray(input.menus)
    ? input.menus.filter((m): m is AdminMenu => allowed.has(m as AdminMenu))
    : [];
  const menus: AdminMenu[] = requestedMenus.length > 0 ? requestedMenus : [...DEFAULT_ADMIN_MENUS];

  const passwordHash = await deps.hashPassword(password);

  const created = await deps.prisma.user.create({
    data: {
      email,
      name,
      role: "ADMIN",
      adminCredential: { create: { passwordHash } },
      adminMenuPermissions: {
        create: menus.map((menu) => ({ menu })),
      },
    },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
    },
  });

  return {
    status: 201,
    body: {
      ok: true,
      role: "ADMIN",
      user: {
        id: created.id,
        name: created.name ?? name,
        email: created.email ?? email,
        role: "ADMIN",
        menus,
      },
    },
  };
}

